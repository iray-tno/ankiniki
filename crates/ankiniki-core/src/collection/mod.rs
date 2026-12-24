//! A collection of Ankiniki's own in one SQLite file: notes from exchange
//! archives, and studying them without Anki. Needs the `collection` feature.
//! See `docs/reference/local-collection.md`.

mod queue;
mod schedule;

pub use queue::{DeckSummary, Due, StudyCard, StudyCounts};
pub use schedule::{Clock, Rating, State};

use std::collections::{BTreeSet, HashMap};
use std::path::Path;
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension, Transaction, TransactionBehavior};
use serde::Serialize;

use crate::archive::{Archive, Card, Note};
use crate::media_refs::{field_media_references, model_media_references};
use crate::update_plan::seconds_since_1970;

/// Marks the file as a collection; "ANKN".
const APPLICATION_ID: i32 = 0x414e_4b4e;
const SCHEMA_VERSION: i32 = 1;

pub struct Collection {
    db: Connection,
}

/// What importing an archive changed, in notes.
#[derive(Debug, Default, Clone, PartialEq, Eq, Serialize)]
pub struct Imported {
    pub added: usize,
    pub updated: usize,
    pub unchanged: usize,
    /// Left alone, because the collection has them from a newer archive.
    pub older: usize,
}

fn describe(error: rusqlite::Error) -> String {
    format!("The collection could not be used: {error}")
}

fn json(value: &impl Serialize) -> Result<String, String> {
    serde_json::to_string(value).map_err(|e| e.to_string())
}

/// IDs of a verified archive fit, as they come from JSON numbers.
fn integer(id: u64) -> rusqlite::Result<i64> {
    i64::try_from(id).map_err(|e| rusqlite::Error::ToSqlConversionFailure(e.into()))
}

impl Collection {
    /// Opens the collection, or creates it if the file does not exist.
    pub fn open(path: &Path) -> Result<Self, String> {
        let mut db = Connection::open(path).map_err(describe)?;
        Self::prepare(&mut db).map_err(|e| format!("Cannot open the collection: {e}"))?;
        Ok(Self { db })
    }

    fn prepare(db: &mut Connection) -> Result<(), String> {
        let text = |e: rusqlite::Error| e.to_string();
        // Another window may be writing.
        db.busy_timeout(Duration::from_secs(5)).map_err(text)?;
        db.pragma_update(None, "foreign_keys", true).map_err(text)?;
        let tx = db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(text)?;
        let number = |name: &str| tx.pragma_query_value(None, name, |row| row.get::<_, i32>(0));
        let application = number("application_id").map_err(text)?;
        let version = number("user_version").map_err(text)?;
        let tables: i32 = tx
            .query_row("select count(*) from sqlite_master", [], |row| row.get(0))
            .map_err(text)?;
        if tables == 0 && application == 0 {
            tx.execute_batch(include_str!("schema.sql")).map_err(text)?;
            tx.pragma_update(None, "application_id", APPLICATION_ID)
                .map_err(text)?;
            tx.pragma_update(None, "user_version", SCHEMA_VERSION)
                .map_err(text)?;
        } else if application != APPLICATION_ID {
            return Err("the file is not an Ankiniki collection".into());
        } else if version != SCHEMA_VERSION {
            return Err(format!(
                "it has version {version}, and this Ankiniki reads version {SCHEMA_VERSION}"
            ));
        }
        tx.commit().map_err(text)
    }

    /// Adds the notes of a verified archive, all or none. A note that was
    /// imported before gets the text, decks and files of a newer archive and
    /// keeps its scheduling and reviews. Nothing is deleted.
    pub fn import(&mut self, archive: &Archive) -> Result<Imported, String> {
        let archived_at = seconds_since_1970(&archive.manifest.created_at)
            .ok_or("The archive has an invalid creation date")?;
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(describe)?;
        let mut models = HashMap::new();
        for model in &archive.models {
            let id = import_model(&tx, &json(model)?).map_err(describe)?;
            models.insert(model.name.as_str(), (id, model_media_references(model)));
        }
        let mut files = HashMap::new();
        for media in &archive.media {
            let bytes = archive.media_bytes.get(&media.path);
            tx.execute(
                "insert into files values (?, ?) on conflict do nothing",
                params![media.sha256, bytes.ok_or("The archive is not consistent")?],
            )
            .map_err(describe)?;
            files.insert(media.name.as_str(), media.sha256.clone());
        }
        let mut cards: HashMap<u64, Vec<&Card>> = HashMap::new();
        for card in &archive.cards {
            cards.entry(card.note_id).or_default().push(card);
        }

        let mut imported = Imported::default();
        for note in &archive.notes {
            let (model_id, model_files) = models
                .get(note.model_name.as_str())
                .ok_or("The archive is not consistent")?;
            let mut names: BTreeSet<_> = model_files.iter().cloned().collect();
            for value in note.fields.0.values() {
                names.extend(field_media_references(value));
            }
            let cards = cards.remove(&note.note_id).unwrap_or_default();
            let cards = cards
                .iter()
                .map(|card| Ok((integer(card.ord)?, card.deck_name.clone())))
                .collect::<rusqlite::Result<_>>()
                .map_err(describe)?;
            let content = NoteContent {
                model_id: *model_id,
                fields: json(&note.fields)?,
                tags: json(&note.tags)?,
                cards,
                files: names
                    .into_iter()
                    .filter_map(|name| {
                        let sha256 = files.get(name.as_str())?.clone();
                        Some((name, sha256))
                    })
                    .collect(),
            };
            match import_note(&tx, note, &content, archived_at).map_err(describe)? {
                Change::Added => imported.added += 1,
                Change::Updated => imported.updated += 1,
                Change::Unchanged => imported.unchanged += 1,
                Change::Older => imported.older += 1,
            }
        }
        tx.execute(
            "delete from files where sha256 not in (select sha256 from note_files)",
            [],
        )
        .map_err(describe)?;
        tx.commit().map_err(describe)?;
        Ok(imported)
    }

    /// A file that a card's note uses.
    pub fn file(&self, card_id: i64, name: &str) -> Result<Option<Vec<u8>>, String> {
        self.db
            .query_row(
                "select content from cards join note_files using (note_id) join files using (sha256)
                 where cards.id = ? and name = ?",
                params![card_id, name],
                |row| row.get(0),
            )
            .optional()
            .map_err(describe)
    }

    /// Writes a consistent copy to a new file, which is a collection itself.
    pub fn back_up(&self, path: &Path) -> Result<(), String> {
        if path.exists() {
            return Err(format!("{} already exists", path.display()));
        }
        let path = path.to_str().ok_or("The path is not valid Unicode")?;
        self.db
            .execute("vacuum into ?", [path])
            .map_err(|e| format!("The backup failed: {e}"))?;
        Ok(())
    }
}

/// What an archive says about a note, in the form it is stored.
#[derive(Debug, PartialEq)]
struct NoteContent {
    model_id: i64,
    fields: String,
    tags: String,
    /// The position and deck of each card.
    cards: BTreeSet<(i64, String)>,
    /// Names and hashes.
    files: BTreeSet<(String, String)>,
}

enum Change {
    Added,
    Updated,
    Unchanged,
    Older,
}

fn import_model(tx: &Transaction, definition: &str) -> rusqlite::Result<i64> {
    tx.execute(
        "insert into models (definition) values (?) on conflict do nothing",
        [definition],
    )?;
    tx.query_row(
        "select id from models where definition = ?",
        [definition],
        |row| row.get(0),
    )
}

fn stored_note(tx: &Transaction, id: i64) -> rusqlite::Result<NoteContent> {
    let mut cards =
        tx.prepare_cached("select ord, deck from cards where note_id = ? and not hidden")?;
    let mut files = tx.prepare_cached("select name, sha256 from note_files where note_id = ?")?;
    let cards = cards
        .query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;
    let files = files
        .query_map([id], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<Result<_, _>>()?;
    tx.query_row(
        "select model_id, fields, tags from notes where id = ?",
        [id],
        |row| {
            Ok(NoteContent {
                model_id: row.get(0)?,
                fields: row.get(1)?,
                tags: row.get(2)?,
                cards,
                files,
            })
        },
    )
}

fn import_note(
    tx: &Transaction,
    note: &Note,
    content: &NoteContent,
    archived_at: i64,
) -> rusqlite::Result<Change> {
    let anki_id = integer(note.note_id)?;
    let existing: Option<(i64, i64)> = tx
        .prepare_cached("select id, archived_at from notes where anki_note_id = ?")?
        .query_row([anki_id], |row| Ok((row.get(0)?, row.get(1)?)))
        .optional()?;
    let (id, change) = match existing {
        Some((_, last)) if last > archived_at => return Ok(Change::Older),
        Some((id, _)) => {
            let same = stored_note(tx, id)? == *content;
            tx.prepare_cached(
                "update notes set model_id = ?, fields = ?, tags = ?, archived_at = ? where id = ?",
            )?
            .execute(params![
                content.model_id,
                content.fields,
                content.tags,
                archived_at,
                id
            ])?;
            if same {
                return Ok(Change::Unchanged);
            }
            (id, Change::Updated)
        }
        None => {
            tx.prepare_cached(
                "insert into notes (model_id, fields, tags, anki_note_id, archived_at)
                 values (?, ?, ?, ?, ?)",
            )?
            .execute(params![
                content.model_id,
                content.fields,
                content.tags,
                anki_id,
                archived_at
            ])?;
            (tx.last_insert_rowid(), Change::Added)
        }
    };
    tx.prepare_cached("update cards set hidden = 1 where note_id = ?")?
        .execute([id])?;
    for (ord, deck) in &content.cards {
        tx.prepare_cached(
            "insert into cards (note_id, ord, deck) values (?, ?, ?)
             on conflict (note_id, ord) do update set deck = excluded.deck, hidden = 0",
        )?
        .execute(params![id, ord, deck])?;
    }
    tx.prepare_cached("delete from note_files where note_id = ?")?
        .execute([id])?;
    for (name, sha256) in &content.files {
        tx.prepare_cached("insert into note_files values (?, ?, ?)")?
            .execute(params![id, name, sha256])?;
    }
    Ok(change)
}
