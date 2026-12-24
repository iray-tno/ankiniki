//! Restores a deck backup (`.apkg`): shows which of its notes come back, then
//! has Anki import the file, or opens it in Anki's own import dialog.

use std::fs::File;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use ankiniki_core::anki_connect::{AnkiClient, RestorePlan};
use ankiniki_core::deck_package::{
    package_notes, PackageNote, COLLECTION_FILES, NEWER_COLLECTION_FILE,
};
use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::archive_import::{anki_url, MAX_ARCHIVE_BYTES};
use crate::SettingsState;

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestorePreview {
    id: u64,
    file_name: String,
    /// `None` when only Anki can tell what is in the file.
    plan: Option<RestorePlan>,
}

#[derive(Debug, Clone)]
struct Previewed {
    path: PathBuf,
    shown: RestorePreview,
}

/// The backup on screen, if it has not been restored.
#[derive(Default)]
pub struct RestoreState(Mutex<Option<Previewed>>);

impl RestoreState {
    fn set(&self, previewed: Option<Previewed>) -> Result<(), String> {
        *self.0.lock().map_err(|e| format!("Mutex poisoned: {e}"))? = previewed;
        Ok(())
    }

    fn get(&self, id: u64) -> Result<Previewed, String> {
        let current = self.0.lock().map_err(|e| format!("Mutex poisoned: {e}"))?;
        let current = current.as_ref().filter(|current| current.shown.id == id);
        let missing = "This backup is no longer shown. Choose the file again.";
        current.cloned().ok_or_else(|| missing.into())
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum Restore {
    /// Anki imported the file. `missing` lists notes that did not come back.
    Applied { restored: usize, missing: Vec<i64> },
    /// Anki changed since the preview. Nothing was imported.
    Changed { preview: RestorePreview },
}

/// `None` for a format whose notes cannot be listed here.
fn read_notes(path: &Path) -> Result<Option<Vec<PackageNote>>, String> {
    let unreadable = |e: String| format!("Not a readable deck package: {e}");
    let file = File::open(path).map_err(|e| unreadable(e.to_string()))?;
    let mut zip = zip::ZipArchive::new(file).map_err(|e| unreadable(e.to_string()))?;
    if zip.index_for_name(NEWER_COLLECTION_FILE).is_some() {
        return Ok(None);
    }
    let found = COLLECTION_FILES
        .iter()
        .find(|name| zip.index_for_name(name).is_some());
    let name = found.ok_or_else(|| unreadable("it has no collection".into()))?;
    let entry = zip.by_name(name).map_err(|e| unreadable(e.to_string()))?;
    let mut bytes = Vec::new();
    entry
        .take(MAX_ARCHIVE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| unreadable(e.to_string()))?;
    if bytes.len() as u64 > MAX_ARCHIVE_BYTES {
        return Err(unreadable("its collection is too large".into()));
    }
    package_notes(&bytes).map(Some)
}

async fn preview(client: &AnkiClient, path: PathBuf) -> Result<Previewed, String> {
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    let file = path.clone();
    let notes = tauri::async_runtime::spawn_blocking(move || read_notes(&file))
        .await
        .map_err(|e| format!("Cannot read the backup: {e}"))??;
    let plan = match notes {
        Some(notes) => Some(
            client
                .plan_restore(&notes)
                .await
                .map_err(|e| e.to_string())?,
        ),
        None => None,
    };
    let file_name = path.file_name().unwrap_or_default().to_string_lossy();
    Ok(Previewed {
        shown: RestorePreview {
            id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
            file_name: file_name.into_owned(),
            plan,
        },
        path,
    })
}

/// Imports the file if it and Anki still give the plan that was shown.
async fn restore(client: &AnkiClient, state: &RestoreState, id: u64) -> Result<Restore, String> {
    let shown = state.get(id)?;
    let current = preview(client, shown.path.clone()).await?;
    if current.shown.plan != shown.shown.plan {
        let preview = current.shown.clone();
        state.set(Some(current))?;
        return Ok(Restore::Changed { preview });
    }
    let plan = current
        .shown
        .plan
        .ok_or("Open this file in Anki to restore it")?;
    let path = shown.path.to_string_lossy();
    let missing = client
        .import_package(&path, &plan.missing)
        .await
        .map_err(|e| e.to_string())?;
    state.set(None)?;
    Ok(Restore::Applied {
        restored: plan.missing.len() - missing.len(),
        missing,
    })
}

/// Asks for an `.apkg` and reads what it would restore. `None` when the user
/// cancels.
#[tauri::command]
pub async fn preview_restore(
    app: AppHandle,
    settings: State<'_, SettingsState>,
    state: State<'_, RestoreState>,
) -> Result<Option<RestorePreview>, String> {
    let client = AnkiClient::new(anki_url(&settings)?);
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Choose a deck backup")
            .add_filter("Anki deck package", &["apkg"])
            .blocking_pick_file()
    })
    .await
    .map_err(|e| format!("Cannot choose a file: {e}"))?;
    let Some(file) = picked else {
        return Ok(None);
    };
    let path = file
        .into_path()
        .map_err(|e| format!("Cannot choose a file: {e}"))?;
    state.set(None)?;
    let previewed = preview(&client, path).await?;
    let shown = previewed.shown.clone();
    state.set(Some(previewed))?;
    Ok(Some(shown))
}

#[tauri::command]
pub async fn apply_restore(
    settings: State<'_, SettingsState>,
    state: State<'_, RestoreState>,
    id: u64,
) -> Result<Restore, String> {
    let client = AnkiClient::new(anki_url(&settings)?);
    restore(&client, &state, id).await
}

/// Leaves the options, and the decision, to Anki's import dialog.
#[tauri::command]
pub async fn open_restore_in_anki(
    settings: State<'_, SettingsState>,
    state: State<'_, RestoreState>,
    id: u64,
) -> Result<(), String> {
    let path = state.get(id)?.path;
    let client = AnkiClient::new(anki_url(&settings)?);
    let opened = client.import_file_in_anki(&path.to_string_lossy()).await;
    opened.map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive_import::tests::filled_anki;
    use std::io::Write;
    use tempfile::NamedTempFile;

    const IDS: [i64; 3] = [1700000000001, 1700000000002, 1700000000003];

    /// Written by Anki's own engine.
    fn backup() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../docs/examples/exchange/packages/backup.apkg")
    }

    fn zip_with(name: &str) -> NamedTempFile {
        let mut file = NamedTempFile::new().unwrap();
        let mut zip = zip::ZipWriter::new(&mut file);
        zip.start_file(name, zip::write::SimpleFileOptions::default())
            .unwrap();
        zip.write_all(b"x").unwrap();
        zip.finish().unwrap();
        file
    }

    #[test]
    fn reads_packages_written_by_anki() {
        let notes = read_notes(&backup()).unwrap().unwrap();
        assert_eq!(notes.iter().map(|n| n.id).collect::<Vec<_>>(), IDS);
        assert_eq!(notes[0].modified, 1700000100);
        assert_eq!(read_notes(zip_with("collection.anki21b").path()), Ok(None));
        assert!(read_notes(zip_with("collection.anki21").path()).is_err());
        assert!(read_notes(zip_with("other").path()).is_err());
    }

    #[tokio::test]
    async fn imports_only_what_was_shown() {
        let (server, anki) = filled_anki().await;
        anki.lock().unwrap().writes.clear();
        let client = AnkiClient::new(server.url());
        let state = RestoreState::default();
        let mut shown = preview(&client, backup()).await.unwrap();
        let id = shown.shown.id;
        assert_eq!(shown.shown.plan.as_ref().unwrap().missing, IDS);

        // As if one note had still been in Anki when this was shown.
        shown.shown.plan.as_mut().unwrap().missing.pop();
        state.set(Some(shown)).unwrap();
        let answer = restore(&client, &state, id).await.unwrap();
        let Restore::Changed { preview } = answer else {
            panic!("not refused");
        };
        assert!(anki.lock().unwrap().writes.is_empty());
        assert!(state.get(id).is_err());

        let answer = restore(&client, &state, preview.id).await.unwrap();
        // The fake counts note IDs from 1, so none has its old ID.
        assert!(matches!(answer, Restore::Applied { restored: 0, missing } if missing == IDS));
        assert_eq!(anki.lock().unwrap().writes.len(), 1);
        assert!(state.get(preview.id).is_err());
    }
}
