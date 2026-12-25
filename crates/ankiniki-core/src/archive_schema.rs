//! Schemas of the archive's JSON files. Unknown keys are rejected everywhere.

use serde_json::{Map, Value};

use crate::archive::{
    ArchiveFile, Card, Counts, Generator, Guarantees, Manifest, Media, Model, ModelKind, Note,
    Source, Template, ARCHIVE_FORMAT, ARCHIVE_FORMAT_VERSION, ARCHIVE_GUARANTEES,
};
use crate::consistency::duplicates;
use crate::js;
use crate::json::{join, Reader};

/// Anki's media folder is flat: a name is a single path segment.
fn is_media_name(name: &str) -> bool {
    !name.is_empty()
        && name != "."
        && name != ".."
        && !name.contains(['/', '\\', '\0'])
        && js::trim(name) == name
}

fn is_utc_timestamp(text: &str) -> bool {
    let matches = |pattern: &str| {
        text.len() == pattern.len()
            && text.bytes().zip(pattern.bytes()).all(|(c, p)| match p {
                b'0' => c.is_ascii_digit(),
                _ => c == p,
            })
    };
    matches("0000-00-00T00:00:00Z") || matches("0000-00-00T00:00:00.000Z")
}

fn check_names(reader: &mut Reader, names: Vec<&String>, path: &str, what: &str) {
    if names.is_empty() {
        reader.issue(path, "Must not be empty");
    }
    if !duplicates(names).is_empty() {
        reader.issue(path, format_args!("{what} names must be unique"));
    }
}

/// Reads one section, adding its problems to the shared list.
pub(crate) fn read_section<T>(
    issues: &mut Vec<String>,
    label: &str,
    value: &Value,
    item: impl FnMut(&mut Reader, &Value, &str) -> Option<T>,
) -> Vec<T> {
    let mut found = Vec::new();
    let items = Reader { issues: &mut found }.as_array(value, "", item);
    issues.extend(found.into_iter().map(|issue| format!("{label}: {issue}")));
    items.unwrap_or_default()
}

pub(crate) fn read_model(reader: &mut Reader, value: &Value, path: &str) -> Option<Model> {
    let map = reader.object(value, path, &["name", "kind", "fields", "templates", "css"])?;
    let name = reader.non_empty(map, path, "name");
    let kind = reader.string(map, path, "kind").and_then(|kind| {
        let parsed = match kind.as_str() {
            "standard" => Some(ModelKind::Standard),
            "cloze" => Some(ModelKind::Cloze),
            _ => None,
        };
        if parsed.is_none() {
            reader.issue(&join(path, "kind"), "Expected \"standard\" or \"cloze\"");
        }
        parsed
    });
    let fields = reader.array(map, path, "fields", |r, v, p| r.as_non_empty(v, p));
    if let Some(fields) = &fields {
        check_names(
            reader,
            fields.iter().collect(),
            &join(path, "fields"),
            "Field",
        );
    }
    let templates = reader.array(map, path, "templates", |r, v, p| {
        let map = r.object(v, p, &["name", "front", "back"])?;
        let name = r.non_empty(map, p, "name");
        let front = r.string(map, p, "front");
        let back = r.string(map, p, "back");
        Some(Template {
            name: name?,
            front: front?,
            back: back?,
        })
    });
    if let Some(templates) = &templates {
        let names = templates.iter().map(|t| &t.name).collect();
        check_names(reader, names, &join(path, "templates"), "Template");
    }
    let css = reader.string(map, path, "css");
    Some(Model {
        name: name?,
        kind: kind?,
        fields: fields?,
        templates: templates?,
        css: css?,
    })
}

pub(crate) fn read_note(reader: &mut Reader, value: &Value, path: &str) -> Option<Note> {
    let map = reader.object(value, path, &["noteId", "modelName", "tags", "fields"])?;
    let note_id = reader.integer(map, path, "noteId", 1);
    let model_name = reader.non_empty(map, path, "modelName");
    let tags = reader.array(map, path, "tags", |r, v, p| r.as_non_empty(v, p));
    let fields = reader.raw_fields(map, path);
    Some(Note {
        note_id: note_id?,
        model_name: model_name?,
        tags: tags?,
        fields: fields?,
    })
}

pub(crate) fn read_card(reader: &mut Reader, value: &Value, path: &str) -> Option<Card> {
    let map = reader.object(value, path, &["cardId", "noteId", "ord", "deckName"])?;
    let card_id = reader.integer(map, path, "cardId", 1);
    let note_id = reader.integer(map, path, "noteId", 1);
    let ord = reader.integer(map, path, "ord", 0);
    let deck_name = reader.non_empty(map, path, "deckName");
    Some(Card {
        card_id: card_id?,
        note_id: note_id?,
        ord: ord?,
        deck_name: deck_name?,
    })
}

fn read_sha256(reader: &mut Reader, map: &Map<String, Value>, path: &str) -> Option<String> {
    let hash = reader.string(map, path, "sha256")?;
    let is_hex = |c| matches!(c, b'0'..=b'9' | b'a'..=b'f');
    if hash.len() != 64 || !hash.bytes().all(is_hex) {
        reader.issue(&join(path, "sha256"), "Expected SHA-256 hex");
        return None;
    }
    Some(hash)
}

pub(crate) fn read_media(reader: &mut Reader, value: &Value, path: &str) -> Option<Media> {
    let map = reader.object(value, path, &["name", "sha256", "byteLength", "path"])?;
    let name = reader.string(map, path, "name");
    if name.as_deref().is_some_and(|name| !is_media_name(name)) {
        reader.issue(&join(path, "name"), "Media names must be one path segment");
    }
    let sha256 = read_sha256(reader, map, path);
    let byte_length = reader.integer(map, path, "byteLength", 0);
    let file_path = reader.string(map, path, "path");
    if let (Some(sha256), Some(file_path)) = (&sha256, &file_path) {
        if *file_path != format!("media/{sha256}") {
            reader.issue(&join(path, "path"), "Media path must be media/<sha256>");
        }
    }
    Some(Media {
        name: name?,
        sha256: sha256?,
        byte_length: byte_length?,
        path: file_path?,
    })
}

fn read_generator(reader: &mut Reader, value: &Value, path: &str) -> Option<Generator> {
    let map = reader.object(value, path, &["name", "version"])?;
    let name = reader.non_empty(map, path, "name");
    let version = reader.non_empty(map, path, "version");
    Some(Generator {
        name: name?,
        version: version?,
    })
}

fn read_source(reader: &mut Reader, value: &Value, path: &str) -> Option<Source> {
    let lesson = value.get("kind").and_then(Value::as_str) == Some("lesson");
    let keys: &[&str] = match lesson {
        true => &["kind", "packageId", "revision", "decks"],
        false => &["kind", "ankiConnectVersion", "decks", "query"],
    };
    let map = reader.object(value, path, keys)?;
    let kind = reader.string(map, path, "kind");
    if !lesson && kind.as_deref().is_some_and(|kind| kind != "ankiconnect") {
        let expected = "Expected \"ankiconnect\" or \"lesson\"";
        reader.issue(&join(path, "kind"), expected);
    }
    let decks = reader.array(map, path, "decks", |r, v, p| r.as_non_empty(v, p));
    if decks.as_ref().is_some_and(Vec::is_empty) {
        reader.issue(&join(path, "decks"), "Must not be empty");
    }
    if lesson {
        let package_id = reader.non_empty(map, path, "packageId");
        let revision = reader.integer(map, path, "revision", 1);
        return Some(Source::Lesson {
            package_id: package_id?,
            revision: revision?,
            decks: decks?,
        });
    }
    let version = reader.integer(map, path, "ankiConnectVersion", 1);
    let query = match map.contains_key("query") {
        true => reader.non_empty(map, path, "query").map(Some),
        false => Some(None),
    };
    Some(Source::AnkiConnect {
        anki_connect_version: version?,
        decks: decks?,
        query: query?,
    })
}

fn read_guarantees(reader: &mut Reader, value: &Value, path: &str) -> Option<Guarantees> {
    let expected = serde_json::to_value(&ARCHIVE_GUARANTEES).expect("plain struct");
    let expected = expected.as_object().expect("plain struct");
    let keys: Vec<_> = expected.keys().map(String::as_str).collect();
    let map = reader.object(value, path, &keys)?;
    for (key, expected) in expected {
        if map.get(key) != Some(expected) {
            reader.issue(&join(path, key), format_args!("Expected {expected}"));
        }
    }
    Some(ARCHIVE_GUARANTEES)
}

fn read_counts(reader: &mut Reader, value: &Value, path: &str) -> Option<Counts> {
    let map = reader.object(value, path, &["models", "notes", "cards", "media"])?;
    let models = reader.integer(map, path, "models", 0);
    let notes = reader.integer(map, path, "notes", 0);
    let cards = reader.integer(map, path, "cards", 0);
    let media = reader.integer(map, path, "media", 0);
    Some(Counts {
        models: models?,
        notes: notes?,
        cards: cards?,
        media: media?,
    })
}

fn read_file_entry(reader: &mut Reader, value: &Value, path: &str) -> Option<ArchiveFile> {
    let map = reader.object(value, path, &["path", "sha256", "byteLength"])?;
    let file_path = reader.non_empty(map, path, "path");
    let sha256 = read_sha256(reader, map, path);
    let byte_length = reader.integer(map, path, "byteLength", 0);
    Some(ArchiveFile {
        path: file_path?,
        sha256: sha256?,
        byte_length: byte_length?,
    })
}

/// The caller has already checked `format` and `formatVersion`.
pub(crate) fn read_manifest(reader: &mut Reader, value: &Value) -> Option<Manifest> {
    let keys = [
        "format",
        "formatVersion",
        "createdAt",
        "generator",
        "source",
        "guarantees",
        "counts",
        "files",
    ];
    let map = reader.object(value, "", &keys)?;
    let created_at = reader.string(map, "", "createdAt");
    if created_at
        .as_deref()
        .is_some_and(|at| !is_utc_timestamp(at))
    {
        reader.issue("createdAt", "Expected a UTC timestamp");
    }
    let generator = reader.nested(map, "generator", read_generator);
    let source = reader.nested(map, "source", read_source);
    let guarantees = reader.nested(map, "guarantees", read_guarantees);
    let counts = reader.nested(map, "counts", read_counts);
    let files = reader.array(map, "", "files", read_file_entry);
    if files.as_ref().is_some_and(|files| files.len() < 4) {
        reader.issue("files", "Expected at least 4 files");
    }
    Some(Manifest {
        format: ARCHIVE_FORMAT.into(),
        format_version: ARCHIVE_FORMAT_VERSION,
        created_at: created_at?,
        generator: generator?,
        source: source?,
        guarantees: guarantees?,
        counts: counts?,
        files: files?,
    })
}
