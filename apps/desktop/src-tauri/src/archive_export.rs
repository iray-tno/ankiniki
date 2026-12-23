//! Exports a deck as an exchange archive. Anki is only read, and the file is
//! written in one step after everything was collected and verified.

use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};

use ankiniki_core::anki_connect::{collect_archive, AnkiClient, CollectOptions};
use ankiniki_core::archive::{build_archive_files, ArchiveFiles, ArchiveInput, Generator};
use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;
use zip::write::SimpleFileOptions;

use crate::archive_import::{anki_url, MAX_ARCHIVE_BYTES};
use crate::progress::write_atomic;
use crate::SettingsState;

#[derive(Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveExport {
    file_name: String,
    notes: usize,
    cards: usize,
    models: usize,
    media: usize,
}

/// A deck name as a file name; `::` and characters Windows refuses become `_`.
fn file_name(deck: &str) -> String {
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
    format!("{}.zip", safe.trim_matches([' ', '.']))
}

fn write_zip(files: &ArchiveFiles) -> Result<Vec<u8>, String> {
    let describe = |e: &dyn std::fmt::Display| format!("Cannot build the zip file: {e}");
    let size: u64 = files.values().map(|bytes| bytes.len() as u64).sum();
    if size > MAX_ARCHIVE_BYTES {
        return Err(format!(
            "Archive contents are {size} bytes; the limit for importing is {MAX_ARCHIVE_BYTES}"
        ));
    }
    let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (path, bytes) in files {
        zip.start_file(path.as_str(), SimpleFileOptions::default())
            .map_err(|e| describe(&e))?;
        zip.write_all(bytes).map_err(|e| describe(&e))?;
    }
    Ok(zip.finish().map_err(|e| describe(&e))?.into_inner())
}

fn write_archive(path: &Path, input: &ArchiveInput) -> Result<(), String> {
    let files = build_archive_files(input).map_err(|e| e.to_string())?;
    write_atomic(path, &write_zip(&files)?).map_err(|e| format!("Cannot write the archive: {e}"))
}

async fn export(
    path: PathBuf,
    url: String,
    deck: String,
    created_at: String,
) -> Result<ArchiveExport, String> {
    let options = CollectOptions {
        deck,
        query: None,
        created_at,
        generator: Generator {
            name: "ankiniki-desktop".into(),
            version: env!("CARGO_PKG_VERSION").into(),
        },
    };
    let input = collect_archive(&AnkiClient::new(url), options).await?;
    let exported = ArchiveExport {
        file_name: path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default(),
        notes: input.notes.len(),
        cards: input.cards.len(),
        models: input.models.len(),
        media: input.media.len(),
    };
    tauri::async_runtime::spawn_blocking(move || write_archive(&path, &input))
        .await
        .map_err(|e| format!("Cannot write the archive: {e}"))??;
    Ok(exported)
}

/// Asks where to save, then exports the deck. `None` when the user cancels.
#[tauri::command]
pub async fn export_archive(
    app: AppHandle,
    settings: State<'_, SettingsState>,
    deck: String,
    created_at: String,
) -> Result<Option<ArchiveExport>, String> {
    let url = anki_url(&settings)?;
    let name = file_name(&deck);
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Save the exchange archive")
            .set_file_name(name)
            .add_filter("Exchange archive", &["zip"])
            .blocking_save_file()
    })
    .await
    .map_err(|e| format!("Cannot choose a file: {e}"))?;
    let Some(file) = picked else {
        return Ok(None);
    };
    let path = file
        .into_path()
        .map_err(|e| format!("Cannot write the archive: {e}"))?;
    export(path, url, deck, created_at).await.map(Some)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive_import::{read_archive, tests::filled_anki};
    use std::fs;
    use tempfile::tempdir;

    const CREATED_AT: &str = "2026-12-23T09:00:00.000Z";

    #[test]
    fn names_files_after_decks() {
        assert_eq!(file_name("日本語::N5 / 単語?"), "日本語_N5 _ 単語_.zip");
        assert_eq!(file_name("a. "), "a.zip");
    }

    #[tokio::test]
    async fn writes_an_archive_the_import_can_read() {
        let (server, _) = filled_anki().await;
        let dir = tempdir().unwrap();
        let path = dir.path().join("deck.zip");
        let export =
            |deck: &str| export(path.clone(), server.url(), deck.into(), CREATED_AT.into());
        let exported = export("Programming").await.unwrap();
        assert_eq!(
            exported,
            ArchiveExport {
                file_name: "deck.zip".into(),
                notes: 3,
                cards: 5,
                models: 3,
                media: 3
            }
        );
        let archive = read_archive(&path).unwrap();
        assert_eq!(archive.manifest.source.decks, ["Programming"]);
        assert_eq!(archive.manifest.created_at, CREATED_AT);
        assert_eq!(archive.notes.len(), 3);

        // A failed export leaves the earlier file and nothing else.
        let before = fs::read(&path).unwrap();
        assert!(export("Nowhere").await.is_err());
        assert!(fs::read(&path).unwrap() == before);
        assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 1);
    }
}
