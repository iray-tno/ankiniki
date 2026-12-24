//! Plans and applies updates of existing notes. Same order, checks and result
//! as `planExchangeArchiveUpdate` and `applyExchangeArchiveUpdate` in
//! `@ankiniki/shared`.

use serde::Serialize;
use serde_json::{json, Map, Value};

use super::apply::{card_difference, cards_by_ord, WRITE_TIMEOUT};
use super::{apply_import, plan_import_with, AnkiClient, AnkiError, Failure, ImportResult, Step};
use super::{APPLY_ACTIONS, READ_TIMEOUT};
use crate::archive::Archive;
use crate::update_plan::{
    matching_models, plan_update, same_text, ExistingNote, NoteUpdate, UpdatePlan,
};

/// Actions planning an update reads, besides `PLAN_ACTIONS`.
pub const UPDATE_PLAN_ACTIONS: [&str; 2] = ["findNotes", "notesInfo"];

/// Actions applying an update uses, besides `APPLY_ACTIONS`.
pub const UPDATE_ACTIONS: [&str; 2] = ["updateNoteFields", "addTags"];

pub(super) const NOTES_PER_REQUEST: usize = 500;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatedNote {
    pub source_note_id: u64,
    pub note_id: i64,
}

/// `ExchangeUpdateResult` in `@ankiniki/shared`. With a `failure`, everything
/// else listed was already written; nothing is rolled back.
#[derive(Debug, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateResult {
    #[serde(flatten)]
    pub import: ImportResult,
    pub notes_updated: Vec<UpdatedNote>,
}

impl AnkiClient {
    /// Leaves out notes that do not exist.
    pub(super) async fn existing_notes(&self, ids: &[i64]) -> Result<Vec<ExistingNote>, AnkiError> {
        let answers: Vec<Value> = self
            .request("notesInfo", json!({ "notes": ids }), READ_TIMEOUT)
            .await?;
        answers
            .into_iter()
            .filter(|answer| answer.get("noteId").is_some())
            .map(serde_json::from_value)
            .collect::<Result<_, _>>()
            .map_err(|e| AnkiError::InvalidResponse(e.to_string()))
    }

    /// Every note of a note type. The search is escaped and checked again.
    async fn notes_of_model(&self, name: &str) -> Result<Vec<ExistingNote>, AnkiError> {
        let mut search = String::from("\"note:");
        for c in name.chars() {
            if matches!(c, '\\' | '"' | '*' | '_' | ':') {
                search.push('\\');
            }
            search.push(c);
        }
        search.push('"');
        let ids: Vec<i64> = self
            .request("findNotes", json!({ "query": search }), READ_TIMEOUT)
            .await?;
        let mut notes = Vec::new();
        for ids in ids.chunks(NOTES_PER_REQUEST) {
            notes.extend(self.existing_notes(ids).await?);
        }
        notes.retain(|note| note.model_name == name);
        Ok(notes)
    }

    /// Returns a warning when the note's cards do not match the archive.
    async fn update_note(
        &self,
        archive: &Archive,
        update: &NoteUpdate,
    ) -> Result<Option<String>, String> {
        let describe = |e: AnkiError| e.to_string();
        let id = update.target_note_id;
        let current = self.existing_notes(&[id]).await.map_err(describe)?.pop();
        let current = current.ok_or("no longer exists in Anki")?;
        let names = |differs: &dyn Fn(&str, &str, &str) -> bool| {
            let fields = update.fields.iter();
            let names: Vec<_> = fields
                .filter(|field| differs(&field.name, &field.before, &field.after))
                .map(|field| field.name.as_str())
                .collect();
            (!names.is_empty()).then(|| names.join(", "))
        };
        if let Some(changed) = names(&|name, before, _| current.field(name) != Some(before)) {
            return Err(format!(
                "changed in Anki after planning ({changed}); nothing was written to it"
            ));
        }
        if !update.fields.is_empty() {
            let fields: Map<_, _> = update
                .fields
                .iter()
                .map(|field| (field.name.clone(), json!(field.after)))
                .collect();
            self.request::<Value>(
                "updateNoteFields",
                json!({ "note": { "id": id, "fields": fields } }),
                WRITE_TIMEOUT,
            )
            .await
            .map_err(describe)?;
        }
        if !update.tags_to_add.is_empty() {
            self.request::<Value>(
                "addTags",
                json!({ "notes": [id], "tags": update.tags_to_add.join(" ") }),
                WRITE_TIMEOUT,
            )
            .await
            .map_err(describe)?;
        }
        if update.fields.is_empty() {
            return Ok(None);
        }

        // AnkiConnect reports success even when an open editor keeps the old text.
        let written = self.existing_notes(&[id]).await.map_err(describe)?.pop();
        let stored = |name: &str| written.as_ref().and_then(|note| note.field(name));
        if let Some(kept) =
            names(&|name, _, after| !stored(name).is_some_and(|text| same_text(text, after)))
        {
            return Err(format!(
                "Anki did not store the new text of {kept}. Close the note in Anki's browser and editor, then try again"
            ));
        }
        let cards = cards_by_ord(self, id).await.map_err(describe)?;
        Ok(card_difference(&cards, archive, update.note_id))
    }
}

/// Reads what [`plan_update`] needs from Anki and plans the update. Only read
/// actions are sent.
pub async fn plan_update_with(
    client: &AnkiClient,
    archive: &Archive,
    overwrite_newer: bool,
) -> Result<UpdatePlan, String> {
    client
        .require_actions("plan an archive update", &UPDATE_PLAN_ACTIONS)
        .await?;
    let base = plan_import_with(client, archive).await?;
    let mut existing = Vec::new();
    for name in matching_models(&base) {
        let notes = client.notes_of_model(name).await;
        existing.extend(notes.map_err(|e| e.to_string())?);
    }
    Ok(plan_update(archive, &base, &existing, overwrite_newer))
}

/// Writes a plan the caller has just made and checked (`can_apply` is true):
/// first everything to create, then the updates. Right before each update the
/// note is read again, and the update is refused if a field to replace changed.
/// The first failed write stops. An error means that nothing was written.
pub async fn apply_update(
    client: &AnkiClient,
    archive: &Archive,
    plan: &UpdatePlan,
) -> Result<UpdateResult, String> {
    let actions = [&APPLY_ACTIONS[..], &UPDATE_ACTIONS[..]].concat();
    client
        .require_actions("apply an archive update", &actions)
        .await?;
    let mut result = UpdateResult {
        import: apply_import(client, archive, &plan.create).await,
        notes_updated: Vec::new(),
    };
    if result.import.failure.is_some() {
        return Ok(result);
    }
    for update in &plan.updates {
        let item = format!("note {}", update.note_id);
        match client.update_note(archive, update).await {
            Ok(warning) => {
                result.notes_updated.push(UpdatedNote {
                    source_note_id: update.note_id,
                    note_id: update.target_note_id,
                });
                let warning = warning.map(|warning| format!("{item}: {warning}"));
                result.import.warnings.extend(warning);
            }
            Err(message) => {
                result.import.failure = Some(Failure::new(Step::Update, item, message));
                break;
            }
        }
    }
    Ok(result)
}
