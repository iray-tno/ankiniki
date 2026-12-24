//! Records of the text that updates replaced, and undoing them. The CLI reads
//! and writes the same folder (`update-records.ts`).

use std::fs::{self, OpenOptions};
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};

use ankiniki_core::anki_connect::{apply_undo, plan_undo_with, AnkiClient, UndoResult};
use ankiniki_core::update_plan::NoteUpdate;
use ankiniki_core::update_undo::{UndoPlan, UpdateRecord};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::archive_import::anki_url;
use crate::progress::write_atomic;
use crate::SettingsState;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecordedUpdate {
    /// File name without its extension; sorts by time.
    id: String,
    created_at: String,
    source: String,
    notes: usize,
    undone_at: Option<String>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum UpdateUndo {
    /// Writing started; `result.failure` tells whether it finished.
    Applied { result: UndoResult },
    /// Something changed since `plan` was shown. Nothing was written.
    Changed { plan: UndoPlan },
}

pub(crate) fn folder(app: &AppHandle) -> Result<PathBuf, String> {
    if let Some(folder) = std::env::var_os("ANKINIKI_UPDATES_PATH").filter(|f| !f.is_empty()) {
        return Ok(folder.into());
    }
    let home = app.path().home_dir();
    let home = home.map_err(|e| format!("Cannot find the home folder: {e}"))?;
    Ok(home.join(".ankiniki").join("updates"))
}

/// The ID becomes a file name, so it is only what a time can contain.
fn file(folder: &Path, id: &str) -> Result<PathBuf, String> {
    let safe = |c: char| c.is_ascii_digit() || matches!(c, '-' | '.' | 'T' | 'Z');
    if !id.starts_with(|c: char| c.is_ascii_digit()) || !id.chars().all(safe) {
        return Err("Invalid update".into());
    }
    Ok(folder.join(format!("{id}.json")))
}

fn load(folder: &Path, id: &str) -> Result<UpdateRecord, String> {
    let json = fs::read(file(folder, id)?).map_err(|e| format!("Cannot read the update: {e}"))?;
    UpdateRecord::parse(&json).map_err(|e| format!("Cannot read the update: {e}"))
}

/// Saves what the updates are about to replace. `now` is an ISO time in UTC.
pub(crate) fn save(
    folder: &Path,
    updates: &[NoteUpdate],
    source: String,
    now: &str,
) -> Result<(), String> {
    let describe =
        |e| format!("The old text could not be saved for an undo, so nothing was changed: {e}");
    let file = file(folder, &now.replace(':', "-"))?;
    let record = UpdateRecord::new(updates, source, now.to_owned());
    let json = serde_json::to_vec_pretty(&record).map_err(|e| e.to_string())?;
    fs::create_dir_all(folder).map_err(describe)?;
    // Never replaces a record: it may be the only copy of the old text.
    let mut new = OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(file)
        .map_err(describe)?;
    new.write_all(&json).map_err(describe)?;
    new.sync_all().map_err(describe)
}

/// Newest first. Files that cannot be read are left out.
fn list(folder: &Path) -> Result<Vec<RecordedUpdate>, String> {
    let entries = match fs::read_dir(folder) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
        entries => entries.map_err(|e| format!("Cannot read the updates: {e}"))?,
    };
    let mut updates: Vec<_> = entries
        .filter_map(|entry| {
            let name = entry.ok()?.file_name().into_string().ok()?;
            let id = name.strip_suffix(".json")?.to_owned();
            let record = load(folder, &id).ok()?;
            Some(RecordedUpdate {
                id,
                created_at: record.created_at,
                source: record.source,
                notes: record.notes.len(),
                undone_at: record.undone_at,
            })
        })
        .collect();
    updates.sort_by(|a, b| b.id.cmp(&a.id));
    Ok(updates)
}

/// Undoes the update if Anki still gives the plan the user was `shown`.
async fn undo(
    client: &AnkiClient,
    folder: &Path,
    id: &str,
    shown: &UndoPlan,
    now: String,
) -> Result<UpdateUndo, String> {
    let mut record = load(folder, id)?;
    let plan = plan_undo_with(client, &record)
        .await
        .map_err(|e| e.to_string())?;
    if plan != *shown {
        return Ok(UpdateUndo::Changed { plan });
    }
    let result = apply_undo(client, &record, &plan).await?;
    if result.failure.is_none() && plan.skipped.is_empty() {
        record.undone_at = Some(now);
        let json = serde_json::to_vec_pretty(&record).map_err(|e| e.to_string())?;
        // Only a mark in the list: the notes themselves were written.
        if let Err(e) = write_atomic(&file(folder, id)?, &json) {
            log::warn!("Cannot mark the update {id} as undone: {e}");
        }
    }
    Ok(UpdateUndo::Applied { result })
}

#[tauri::command]
pub async fn list_updates(app: AppHandle) -> Result<Vec<RecordedUpdate>, String> {
    list(&folder(&app)?)
}

/// What undoing the update would change. Reads only.
#[tauri::command]
pub async fn preview_update_undo(
    app: AppHandle,
    settings: State<'_, SettingsState>,
    id: String,
) -> Result<UndoPlan, String> {
    let record = load(&folder(&app)?, &id)?;
    let client = AnkiClient::new(anki_url(&settings)?);
    let plan = plan_undo_with(&client, &record).await;
    plan.map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn undo_update(
    app: AppHandle,
    settings: State<'_, SettingsState>,
    id: String,
    plan: UndoPlan,
    now: String,
) -> Result<UpdateUndo, String> {
    let client = AnkiClient::new(anki_url(&settings)?);
    undo(&client, &folder(&app)?, &id, &plan, now).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive_import::tests::filled_anki;
    use ankiniki_core::update_plan::{FieldChange, MatchedBy};
    use serde_json::json;
    use tempfile::tempdir;

    const NOW: &str = "2026-12-25T01:02:03.456Z";
    const ID: &str = "2026-12-25T01-02-03.456Z";

    #[tokio::test]
    async fn undoes_what_was_shown_and_marks_the_record() {
        let (server, anki) = filled_anki().await;
        let client = AnkiClient::new(server.url());
        let folder = tempdir().unwrap();
        let folder = folder.path().join("new");
        let update = NoteUpdate {
            note_id: 9,
            target_note_id: 1,
            matched_by: MatchedBy::Id,
            fields: vec![FieldChange {
                name: "Back".into(),
                before: "old".into(),
                after: "new".into(),
            }],
            tags_to_add: vec![],
        };
        assert_eq!(list(&folder).unwrap(), []);
        save(
            &folder,
            std::slice::from_ref(&update),
            "deck.zip".into(),
            NOW,
        )
        .unwrap();
        // The old text is never replaced by a second record.
        let again = save(&folder, &[update], "other.zip".into(), NOW);
        assert!(again.unwrap_err().contains("nothing was changed"));
        assert!(load(&folder, "../secret").is_err());
        fs::write(folder.join("2026.json"), "{").unwrap();
        let listed = list(&folder).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!((listed[0].id.as_str(), listed[0].notes), (ID, 1));

        let back = |text: &str| anki.lock().unwrap().notes[0]["fields"]["Back"] = json!(text);
        back("new");
        let shown = plan_undo_with(&client, &load(&folder, ID).unwrap())
            .await
            .unwrap();
        // As the renderer sends it back.
        let shown = serde_json::from_value(serde_json::to_value(shown).unwrap()).unwrap();
        back("edited");
        let answer = undo(&client, &folder, ID, &shown, NOW.into())
            .await
            .unwrap();
        assert!(matches!(answer, UpdateUndo::Changed { plan } if plan.skipped.len() == 1));
        back("new");
        let answer = undo(&client, &folder, ID, &shown, NOW.into())
            .await
            .unwrap();
        assert!(matches!(answer, UpdateUndo::Applied { result } if result.undone == [1]));
        assert_eq!(anki.lock().unwrap().notes[0]["fields"]["Back"], "old");
        assert_eq!(list(&folder).unwrap()[0].undone_at.as_deref(), Some(NOW));
    }
}
