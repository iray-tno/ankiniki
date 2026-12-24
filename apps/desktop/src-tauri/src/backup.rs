//! Backs up decks as `.apkg` files in a folder the user chooses. Anki writes
//! the files; this only picks new names and checks that they are there.

use std::path::{Path, PathBuf};

use ankiniki_core::anki_connect::AnkiClient;
use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::archive_import::{anki_url, ImportState};
use crate::SettingsState;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeckBackup {
    deck: String,
    path: String,
    /// Cards of the deck that a filtered deck had borrowed.
    missing_cards: usize,
}

/// A deck name as a file name; `::` and characters Windows refuses become `_`.
pub(crate) fn file_name(deck: &str) -> String {
    let safe: String = deck
        .replace("::", "_")
        .chars()
        .map(|c| {
            if c.is_control() || r#"\/:*?"<>|"#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    safe.trim_matches([' ', '.']).to_owned()
}

/// A file that does not exist yet, so that no earlier backup is replaced.
fn new_file(folder: &Path, deck: &str, stamp: &str) -> PathBuf {
    let name = format!("{}-{stamp}", file_name(deck));
    let mut path = folder.join(format!("{name}.apkg"));
    let mut n = 2;
    while path.exists() {
        path = folder.join(format!("{name}-{n}.apkg"));
        n += 1;
    }
    path
}

/// Stops at the first deck that fails.
async fn back_up(
    client: &AnkiClient,
    decks: &[String],
    folder: &Path,
    stamp: &str,
) -> Result<Vec<DeckBackup>, String> {
    // It becomes part of a file name.
    if !stamp
        .chars()
        .all(|c| c.is_ascii_digit() || matches!(c, '-' | '_'))
    {
        return Err("Invalid backup time".into());
    }
    let mut backups = Vec::new();
    for deck in decks {
        let file = new_file(folder, deck, stamp);
        let path = file.to_string_lossy().into_owned();
        let missing_cards = client
            .cards_missing_from_package(deck)
            .await
            .map_err(|e| e.to_string())?;
        client
            .export_package(deck, &path)
            .await
            .map_err(|e| e.to_string())?;
        if !file.metadata().is_ok_and(|written| written.len() > 0) {
            return Err(format!(
                "Anki reported a backup, but {path} is not there. Is Anki running on another computer?"
            ));
        }
        backups.push(DeckBackup {
            deck: deck.clone(),
            path,
            missing_cards,
        });
    }
    Ok(backups)
}

async fn pick_folder(app: AppHandle) -> Result<Option<PathBuf>, String> {
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Choose a folder for the backup")
            .blocking_pick_folder()
    })
    .await
    .map_err(|e| format!("Cannot choose a folder: {e}"))?;
    picked
        .map(|folder| {
            folder
                .into_path()
                .map_err(|e| format!("Cannot choose a folder: {e}"))
        })
        .transpose()
}

/// Backs up a deck with its subdecks. `None` when the user cancels.
#[tauri::command]
pub async fn back_up_deck(
    app: AppHandle,
    settings: State<'_, SettingsState>,
    deck: String,
    stamp: String,
) -> Result<Option<Vec<DeckBackup>>, String> {
    let client = AnkiClient::new(anki_url(&settings)?);
    let Some(folder) = pick_folder(app).await? else {
        return Ok(None);
    };
    back_up(&client, &[deck], &folder, &stamp).await.map(Some)
}

/// Backs up the decks of the notes that the preview `id` would change. The
/// preview can still be applied afterwards. `None` when the user cancels.
#[tauri::command]
pub async fn back_up_previewed_notes(
    app: AppHandle,
    settings: State<'_, SettingsState>,
    state: State<'_, ImportState>,
    id: u64,
    stamp: String,
) -> Result<Option<Vec<DeckBackup>>, String> {
    let client = AnkiClient::new(anki_url(&settings)?);
    let notes = state.updated_notes(id)?;
    let decks = client
        .decks_of_notes(&notes)
        .await
        .map_err(|e| e.to_string())?;
    let Some(folder) = pick_folder(app).await? else {
        return Ok(None);
    };
    back_up(&client, &decks, &folder, &stamp).await.map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive_import::tests::filled_anki;
    use std::fs;
    use tempfile::tempdir;

    const STAMP: &str = "2026-12-24_130509";

    #[test]
    fn names_files_after_decks() {
        assert_eq!(file_name("日本語::N5 / 単語?"), "日本語_N5 _ 単語_");
        assert_eq!(file_name("a. "), "a");
    }

    #[tokio::test]
    async fn writes_a_new_file_for_every_backup() {
        let (server, anki) = filled_anki().await;
        let client = AnkiClient::new(server.url());
        let folder = tempdir().unwrap();
        let decks = client.decks_of_notes(&[1]).await.unwrap();
        assert_eq!(decks, ["Programming::Basics", "Review::Reversed"]);

        for _ in 0..2 {
            back_up(&client, &decks, folder.path(), STAMP)
                .await
                .unwrap();
        }
        let mut files: Vec<_> = fs::read_dir(folder.path())
            .unwrap()
            .map(|file| file.unwrap().file_name().into_string().unwrap())
            .collect();
        files.sort();
        assert_eq!(
            files,
            [
                "Programming_Basics-2026-12-24_130509-2.apkg",
                "Programming_Basics-2026-12-24_130509.apkg",
                "Review_Reversed-2026-12-24_130509-2.apkg",
                "Review_Reversed-2026-12-24_130509.apkg",
            ]
        );

        // Anki says so, but there is no file here.
        anki.lock().unwrap().writes_packages_elsewhere = true;
        let error = back_up(&client, &decks, folder.path(), STAMP).await;
        assert!(error.unwrap_err().contains("another computer"));
        let error = back_up(&client, &["Nowhere".into()], folder.path(), STAMP).await;
        assert!(error.unwrap_err().contains("could not export"));
        assert!(back_up(&client, &decks, folder.path(), "../x")
            .await
            .is_err());
    }
}
