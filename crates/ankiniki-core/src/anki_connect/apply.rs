//! Writes an import plan to Anki. Same order, checks and result as
//! `applyExchangeArchiveImport` in `@ankiniki/shared`.

use std::collections::{BTreeMap, HashMap};
use std::fmt::Display;
use std::time::Duration;

use crate::archive::{Archive, ModelKind};
use crate::import_plan::{DeckAction, ImportPlan, MediaAction, ModelPlan, NotePlan};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::{AnkiClient, AnkiError};

/// Giving up on a write that Anki still finishes would misreport it, so writes
/// get much longer than queries.
pub(super) const WRITE_TIMEOUT: Duration = Duration::from_secs(120);

/// Matches `EXCHANGE_APPLY_ACTIONS` in `@ankiniki/shared`.
pub const APPLY_ACTIONS: [&str; 7] = [
    "createModel",
    "createDeck",
    "storeMediaFile",
    "addNote",
    "notesInfo",
    "cardsInfo",
    "changeDeck",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum Step {
    Model,
    Deck,
    Media,
    Note,
    Move,
    /// Only in the result of an update.
    Update,
}

#[derive(Debug, PartialEq, Eq, Serialize)]
pub struct Failure {
    pub step: Step,
    pub item: String,
    pub message: String,
}

impl Failure {
    pub(super) fn new(step: Step, item: impl Into<String>, message: impl Display) -> Self {
        Self {
            step,
            item: item.into(),
            message: message.to_string(),
        }
    }
}

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddedNote {
    pub source_note_id: u64,
    pub note_id: i64,
}

/// `ExchangeImportResult` in `@ankiniki/shared`. With a `failure`, everything
/// else listed was already written; nothing is rolled back.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportResult {
    pub models_created: Vec<String>,
    pub decks_created: Vec<String>,
    pub media_stored: Vec<String>,
    pub notes_added: Vec<AddedNote>,
    pub cards_moved: usize,
    pub warnings: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failure: Option<Failure>,
}

/// AnkiConnect answers `{}` for a note it cannot find.
#[derive(Deserialize)]
struct NoteCards {
    #[serde(default)]
    cards: Vec<i64>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GeneratedCard {
    card_id: i64,
    ord: u64,
}

fn join<'a>(ords: impl IntoIterator<Item = &'a u64>) -> String {
    let ords: Vec<_> = ords.into_iter().map(u64::to_string).collect();
    ords.join(", ")
}

/// The cards Anki made for a note, by template or cloze position.
pub(super) async fn cards_by_ord(
    client: &AnkiClient,
    note_id: i64,
) -> Result<BTreeMap<u64, i64>, AnkiError> {
    let info: Vec<NoteCards> = client
        .request("notesInfo", json!({ "notes": [note_id] }), WRITE_TIMEOUT)
        .await?;
    let card_ids = info.into_iter().next().map(|n| n.cards).unwrap_or_default();
    let cards: Vec<GeneratedCard> = client
        .request("cardsInfo", json!({ "cards": card_ids }), WRITE_TIMEOUT)
        .await?;
    Ok(cards.into_iter().map(|c| (c.ord, c.card_id)).collect())
}

/// Describes cards that are not the ones the archive has for a note.
pub(super) fn card_difference(
    generated: &BTreeMap<u64, i64>,
    archive: &Archive,
    note_id: u64,
) -> Option<String> {
    let mut expected: Vec<_> = archive
        .cards
        .iter()
        .filter(|card| card.note_id == note_id)
        .map(|card| card.ord)
        .collect();
    expected.sort_unstable();
    (!generated.keys().eq(&expected)).then(|| {
        format!(
            "Anki generated card ordinals [{}], archive has [{}]",
            join(generated.keys()),
            join(&expected)
        )
    })
}

/// Applies a plan the caller has just made and checked: `can_apply` is true and
/// AnkiConnect supports [`APPLY_ACTIONS`].
pub async fn apply_import(
    client: &AnkiClient,
    archive: &Archive,
    plan: &ImportPlan,
) -> ImportResult {
    let mut result = ImportResult::default();
    result.failure = write(client, archive, plan, &mut result).await.err();
    result
}

async fn write(
    client: &AnkiClient,
    archive: &Archive,
    plan: &ImportPlan,
    result: &mut ImportResult,
) -> Result<(), Failure> {
    for entry in &plan.models {
        let ModelPlan::Create { name } = entry else {
            continue;
        };
        let fail = |e: &dyn Display| Failure::new(Step::Model, name, e);
        let model = archive
            .models
            .iter()
            .find(|m| m.name == *name)
            .ok_or_else(|| fail(&"not in the archive"))?;
        let templates: Vec<_> = model
            .templates
            .iter()
            .map(|t| json!({ "Name": t.name, "Front": t.front, "Back": t.back }))
            .collect();
        client
            .request::<Value>(
                "createModel",
                json!({
                    "modelName": model.name,
                    "inOrderFields": model.fields,
                    "css": model.css,
                    "isCloze": matches!(model.kind, ModelKind::Cloze),
                    "cardTemplates": templates,
                }),
                WRITE_TIMEOUT,
            )
            .await
            .map_err(|e| fail(&e))?;
        result.models_created.push(name.clone());
    }

    for deck in &plan.decks {
        if deck.action != DeckAction::Create {
            continue;
        }
        client
            .request::<Value>("createDeck", json!({ "deck": deck.name }), WRITE_TIMEOUT)
            .await
            .map_err(|e| Failure::new(Step::Deck, &deck.name, e))?;
        result.decks_created.push(deck.name.clone());
    }

    for entry in &plan.media {
        if entry.action != MediaAction::Store {
            continue;
        }
        let name = &entry.name;
        let fail = |e: &dyn Display| Failure::new(Step::Media, name, e);
        let bytes = archive
            .media
            .iter()
            .find(|m| m.name == *name)
            .and_then(|m| archive.media_bytes.get(&m.path))
            .ok_or_else(|| fail(&"not in the archive"))?;
        let stored: String = client
            .request(
                "storeMediaFile",
                json!({
                    "filename": name,
                    "data": STANDARD.encode(bytes),
                    "deleteExisting": false,
                }),
                WRITE_TIMEOUT,
            )
            .await
            .map_err(|e| fail(&e))?;
        if stored != *name {
            return Err(fail(&format!(
                "Anki stored the file as \"{stored}\"; a file with this name appeared after planning"
            )));
        }
        result.media_stored.push(name.clone());
    }

    let notes: HashMap<_, _> = archive.notes.iter().map(|n| (n.note_id, n)).collect();
    for entry in &plan.notes {
        let NotePlan::Create {
            note_id: source_note_id,
            deck_name,
            moves,
        } = entry
        else {
            continue;
        };
        let item = format!("note {source_note_id}");
        let note = notes
            .get(source_note_id)
            .ok_or_else(|| Failure::new(Step::Note, &item, "not in the archive"))?;
        let note_id: i64 = client
            .request(
                "addNote",
                json!({ "note": {
                    "deckName": deck_name,
                    "modelName": note.model_name,
                    "fields": note.fields,
                    "tags": note.tags,
                }}),
                WRITE_TIMEOUT,
            )
            .await
            .map_err(|e| Failure::new(Step::Note, &item, e))?;
        result.notes_added.push(AddedNote {
            source_note_id: *source_note_id,
            note_id,
        });

        let by_ord = cards_by_ord(client, note_id)
            .await
            .map_err(|e| Failure::new(Step::Move, &item, e))?;
        if let Some(difference) = card_difference(&by_ord, archive, *source_note_id) {
            result.warnings.push(format!("{item}: {difference}"));
        }
        for card in moves {
            let Some(card_id) = by_ord.get(&card.ord) else {
                continue;
            };
            client
                .request::<Value>(
                    "changeDeck",
                    json!({ "cards": [card_id], "deck": card.deck_name }),
                    WRITE_TIMEOUT,
                )
                .await
                .map_err(|e| Failure::new(Step::Move, format!("{item} card {}", card.ord), e))?;
            result.cards_moved += 1;
        }
    }
    Ok(())
}
