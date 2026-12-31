//! Undoes an update of existing notes. Same record format and rules as
//! `anki-update-undo.ts` in `@ankiniki/shared`: a field that still holds the
//! text the update wrote gets its old text back, one that already has the old
//! text needs nothing, and any other text means the note was edited since.

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::update_plan::{same_text, ExistingNote, FieldChange, NoteUpdate};

const FORMAT: &str = "ankiniki-update-record";
const VERSION: u32 = 1;
/// The update removed tags. Only the CLI writes these (`note import <file>.json
/// --update`); an app that only knows version 1 would forget those tags.
const VERSION_WITH_REMOVED_TAGS: u32 = 2;

/// What an update is about to replace, saved before it writes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateRecord {
    format: String,
    version: u32,
    pub created_at: String,
    /// Name of the file the update came from.
    pub source: String,
    /// Set once nothing of this update is left to undo.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undone_at: Option<String>,
    pub notes: Vec<RecordedNote>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedNote {
    pub note_id: i64,
    pub fields: Vec<FieldChange>,
    pub tags_added: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tags_removed: Vec<String>,
}

impl UpdateRecord {
    pub fn new(updates: &[NoteUpdate], source: String, created_at: String) -> Self {
        let notes = updates.iter().map(|update| RecordedNote {
            note_id: update.target_note_id,
            fields: update.fields.clone(),
            tags_added: update.tags_to_add.clone(),
            tags_removed: Vec::new(),
        });
        Self {
            format: FORMAT.into(),
            version: VERSION,
            created_at,
            source,
            undone_at: None,
            notes: notes.collect(),
        }
    }

    pub fn parse(json: &[u8]) -> Result<Self, String> {
        let record: Self = serde_json::from_slice(json).map_err(|e| e.to_string())?;
        if record.format != FORMAT
            || ![VERSION, VERSION_WITH_REMOVED_TAGS].contains(&record.version)
        {
            return Err("not an update record this version can read".into());
        }
        Ok(record)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteUndo {
    pub note_id: i64,
    /// `before` is the text now in Anki, `after` the text put back.
    pub fields: Vec<FieldChange>,
    pub tags_to_remove: Vec<String>,
    pub tags_to_add: Vec<String>,
    /// The tags of the note afterwards.
    pub tags: Vec<String>,
}

/// Why a note is left alone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "reason", rename_all = "kebab-case")]
pub enum SkipReason {
    /// These fields were edited in Anki after the update.
    Edited {
        fields: Vec<String>,
    },
    Missing,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedNote {
    pub note_id: i64,
    #[serde(flatten)]
    pub reason: SkipReason,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UndoPlan {
    pub undos: Vec<NoteUndo>,
    /// Notes that are already as they were before the update.
    pub unchanged: Vec<i64>,
    pub skipped: Vec<SkippedNote>,
}

impl UndoPlan {
    /// Whether undoing would put back or remove nothing more.
    pub fn nothing_to_undo(&self) -> bool {
        self.undos.is_empty() && self.skipped.is_empty()
    }
}

fn plan_note(recorded: &RecordedNote, note: Option<&ExistingNote>) -> Result<NoteUndo, SkipReason> {
    let note = note.ok_or(SkipReason::Missing)?;
    let holds = |field: &FieldChange, text: &str| {
        note.field(&field.name)
            .is_some_and(|now| same_text(now, text))
    };
    let edited: Vec<_> = recorded
        .fields
        .iter()
        .filter(|field| !holds(field, &field.after) && !holds(field, &field.before))
        .map(|field| field.name.clone())
        .collect();
    if !edited.is_empty() {
        return Err(SkipReason::Edited { fields: edited });
    }
    // Anki ignores case when comparing tags.
    let added: Vec<_> = recorded
        .tags_added
        .iter()
        .map(|t| t.to_lowercase())
        .collect();
    let present: Vec<_> = note.tags.iter().map(|t| t.to_lowercase()).collect();
    let removed = recorded.tags_removed.iter();
    let tags_to_add: Vec<_> = removed
        .filter(|tag| !present.contains(&tag.to_lowercase()))
        .cloned()
        .collect();
    let (tags_to_remove, mut tags): (Vec<_>, Vec<_>) = note
        .tags
        .iter()
        .cloned()
        .partition(|tag| added.contains(&tag.to_lowercase()));
    tags.extend(tags_to_add.iter().cloned());
    let fields = recorded.fields.iter();
    let fields = fields.filter(|field| !holds(field, &field.before));
    Ok(NoteUndo {
        note_id: recorded.note_id,
        fields: fields
            .map(|field| FieldChange {
                name: field.name.clone(),
                before: note.field(&field.name).unwrap_or_default().to_owned(),
                after: field.before.clone(),
            })
            .collect(),
        tags_to_remove,
        tags_to_add,
        tags,
    })
}

/// `existing` holds the recorded notes that are still in Anki.
pub fn plan_undo(notes: &[RecordedNote], existing: &[ExistingNote]) -> UndoPlan {
    let existing: HashMap<_, _> = existing.iter().map(|note| (note.note_id, note)).collect();
    let mut plan = UndoPlan::default();
    for recorded in notes {
        let note_id = recorded.note_id;
        match plan_note(recorded, existing.get(&note_id).copied()) {
            Err(reason) => plan.skipped.push(SkippedNote { note_id, reason }),
            Ok(undo)
                if undo.fields.is_empty()
                    && undo.tags_to_remove.is_empty()
                    && undo.tags_to_add.is_empty() =>
            {
                plan.unchanged.push(note_id)
            }
            Ok(undo) => plan.undos.push(undo),
        }
    }
    plan
}
