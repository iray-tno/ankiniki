//! Reads and writes what [`crate::update_undo`] plans. Same order and checks as
//! `planUpdateUndo` and `applyUpdateUndo` in `@ankiniki/shared`.

use serde::Serialize;
use serde_json::{json, Map, Value};

use super::apply::WRITE_TIMEOUT;
use super::update::NOTES_PER_REQUEST;
use super::{AnkiClient, AnkiError};
use crate::update_plan::same_text;
use crate::update_undo::{plan_undo, NoteUndo, RecordedNote, UndoPlan, UpdateRecord};

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndoFailure {
    pub note_id: i64,
    pub message: String,
}

/// Everything in `undone` was written, also when there is a `failure`.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct UndoResult {
    pub undone: Vec<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub failure: Option<UndoFailure>,
}

async fn plan_notes(client: &AnkiClient, notes: &[RecordedNote]) -> Result<UndoPlan, AnkiError> {
    let ids: Vec<_> = notes.iter().map(|note| note.note_id).collect();
    let mut existing = Vec::new();
    for ids in ids.chunks(NOTES_PER_REQUEST) {
        existing.extend(client.existing_notes(ids).await?);
    }
    Ok(plan_undo(notes, &existing))
}

async fn undo_note(
    client: &AnkiClient,
    recorded: &RecordedNote,
    undo: &NoteUndo,
) -> Result<(), String> {
    let describe = |e: AnkiError| e.to_string();
    let current = plan_notes(client, std::slice::from_ref(recorded)).await;
    if current.map_err(describe)?.undos != std::slice::from_ref(undo) {
        return Err("changed in Anki after planning; nothing was written to it".into());
    }
    let fields = undo.fields.iter();
    let fields: Map<_, _> = fields
        .map(|field| (field.name.clone(), json!(field.after)))
        .collect();
    let mut note = json!({ "id": undo.note_id, "fields": fields });
    // Removing tags by name would, in some versions, also take their subtags.
    if !undo.tags_to_remove.is_empty() || !undo.tags_to_add.is_empty() {
        note["tags"] = json!(undo.tags);
    }
    client
        .request::<Value>("updateNote", json!({ "note": note }), WRITE_TIMEOUT)
        .await
        .map_err(describe)?;

    // AnkiConnect reports success even when an open editor keeps the old text.
    let written = client.existing_notes(&[undo.note_id]).await;
    let written = written.map_err(describe)?.pop();
    let stored = |name: &str| written.as_ref().and_then(|note| note.field(name));
    let kept = undo.fields.iter();
    let kept: Vec<_> = kept
        .filter(|field| !stored(&field.name).is_some_and(|text| same_text(text, &field.after)))
        .map(|field| field.name.as_str())
        .collect();
    if kept.is_empty() {
        return Ok(());
    }
    Err(format!(
        "Anki did not store the old text of {}. Close the note in Anki's browser and editor, then try again",
        kept.join(", ")
    ))
}

/// Works out what undoing the update would change, reading only.
pub async fn plan_undo_with(
    client: &AnkiClient,
    record: &UpdateRecord,
) -> Result<UndoPlan, AnkiError> {
    plan_notes(client, &record.notes).await
}

/// Writes a plan of [`plan_undo_with`]. Each note is read again right before,
/// and the first one that changed since planning, or that fails, stops. An
/// error means that nothing was written.
pub async fn apply_undo(
    client: &AnkiClient,
    record: &UpdateRecord,
    plan: &UndoPlan,
) -> Result<UndoResult, String> {
    client
        .require_actions("undo an update", &["updateNote"])
        .await?;
    let mut result = UndoResult::default();
    for undo in &plan.undos {
        let note_id = undo.note_id;
        let recorded = record.notes.iter().find(|note| note.note_id == note_id);
        let written = match recorded {
            Some(recorded) => undo_note(client, recorded, undo).await,
            None => Err("is not part of this update".into()),
        };
        if let Err(message) = written {
            result.failure = Some(UndoFailure { note_id, message });
            break;
        }
        result.undone.push(note_id);
    }
    Ok(result)
}
