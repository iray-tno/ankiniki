use serde::Serialize;
use serde_json::Value;

use crate::json::{to_pretty_json, Reader};
use crate::{ExchangeError, RawFields};

/// Note content, not a backup of models, media, card decks or review state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteRecord {
    /// ID in the source collection. Importing never updates that note.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note_id: Option<u64>,
    pub deck_name: String,
    pub model_name: String,
    pub tags: Vec<String>,
    pub fields: RawFields,
}

fn read_record(reader: &mut Reader, value: &Value, path: &str) -> Option<NoteRecord> {
    let keys = ["noteId", "deckName", "modelName", "tags", "fields"];
    let map = reader.object(value, path, &keys)?;
    let note_id = match map.contains_key("noteId") {
        true => reader.integer(map, path, "noteId", 0).map(Some),
        false => Some(None),
    };
    let deck_name = reader.non_empty(map, path, "deckName");
    let model_name = reader.non_empty(map, path, "modelName");
    let tags = match map.contains_key("tags") {
        true => reader.array(map, path, "tags", |r, tag, path| r.as_string(tag, path)),
        false => Some(Vec::new()),
    };
    let fields = reader.raw_fields(map, path);
    Some(NoteRecord {
        note_id: note_id?,
        deck_name: deck_name?,
        model_name: model_name?,
        tags: tags?,
        fields: fields?,
    })
}

/// Parses the array written by `export --format json`. Unknown keys are
/// rejected rather than dropped. Authoring input (`front`/`back` cards and
/// envelopes) is a separate format and is not accepted here.
pub fn parse_note_records(text: &str) -> Result<Vec<NoteRecord>, ExchangeError> {
    let value: Value = serde_json::from_str(text)
        .map_err(|error| ExchangeError::new(format!("Not valid JSON: {error}"), Vec::new()))?;
    let mut issues = Vec::new();
    let records = Reader {
        issues: &mut issues,
    }
    .as_array(&value, "", read_record);
    match records {
        Some(records) if issues.is_empty() => Ok(records),
        _ => Err(ExchangeError::new("Invalid note records", issues)),
    }
}

/// Writes records as two-space indented JSON with a final newline.
pub fn serialize_note_records(records: &[NoteRecord]) -> String {
    to_pretty_json(&records)
}
