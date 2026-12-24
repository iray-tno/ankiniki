//! Studying without Anki, in the collection of `ankiniki_core::collection`.
//! It lives in the app's data folder; Anki is never contacted here.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use ankiniki_core::card_sounds::CardSounds;
use ankiniki_core::collection::{
    Clock, Collection, DeckSummary, Due, Imported, Rating, State as CardState, StudyCard,
    StudyCounts,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use serde_json::{json, Map, Value};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::{DialogExt, FilePath};

use crate::archive_import::read_archive;

/// The open collection. Opened on first use, so that a damaged file does not
/// keep the rest of the app from starting.
#[derive(Default, Clone)]
pub struct LocalState(Arc<Mutex<Option<Collection>>>);

#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalImport {
    file_name: String,
    #[serde(flatten)]
    imported: Imported,
}

/// A card in the form of AnkiConnect's `cardsInfo`, which the renderer shows.
#[derive(Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalCard {
    card_id: i64,
    version: i64,
    ord: u64,
    state: CardState,
    question: String,
    answer: String,
    fields: Map<String, Value>,
    sounds: CardSounds,
    due: [Due; 4],
}

#[derive(Debug, PartialEq, Serialize)]
pub struct LocalStudy {
    card: Option<LocalCard>,
    left: StudyCounts,
}

impl From<StudyCard> for LocalCard {
    fn from(card: StudyCard) -> Self {
        let failed = "<p>This card's template cannot be shown without Anki.</p>";
        let (question, answer, sounds) = match card.html {
            Some(html) => (html.question, html.answer, html.sounds),
            None => (failed.into(), failed.into(), CardSounds::default()),
        };
        let fields = card.fields.into_iter().enumerate();
        Self {
            card_id: card.card_id,
            version: card.version,
            ord: card.ord,
            state: card.state,
            question,
            answer,
            fields: fields
                .map(|(order, (name, value))| (name, json!({ "value": value, "order": order })))
                .collect(),
            sounds,
            due: card.due,
        }
    }
}

fn study(collection: &Collection, deck: &str, clock: Clock) -> Result<LocalStudy, String> {
    let (card, left) = collection.next_card(deck, clock)?;
    Ok(LocalStudy {
        card: card.map(LocalCard::from),
        left,
    })
}

fn import(collection: &mut Collection, path: &Path) -> Result<LocalImport, String> {
    let imported = collection.import(&read_archive(path)?)?;
    let file_name = path.file_name().unwrap_or_default().to_string_lossy();
    Ok(LocalImport {
        file_name: file_name.into_owned(),
        imported,
    })
}

/// Runs `work` with the collection, away from the window's thread.
async fn with_collection<T: Send + 'static>(
    app: &AppHandle,
    state: &LocalState,
    work: impl FnOnce(&mut Collection) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    let folder = app.path().app_local_data_dir();
    let folder = folder
        .map_err(|e| format!("Cannot find the app's folder: {e}"))?
        .join("collection");
    let state = state.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut current = state.0.lock().map_err(|e| format!("Mutex poisoned: {e}"))?;
        if current.is_none() {
            std::fs::create_dir_all(&folder)
                .map_err(|e| format!("Cannot create the collection: {e}"))?;
            *current = Some(Collection::open(&folder.join("local.db"))?);
        }
        work(current.as_mut().ok_or("The collection is not open")?)
    })
    .await
    .map_err(|e| format!("The collection could not be used: {e}"))?
}

async fn pick(
    app: &AppHandle,
    dialog: impl FnOnce(AppHandle) -> Option<FilePath> + Send + 'static,
) -> Result<Option<PathBuf>, String> {
    let app = app.clone();
    let failed = |e: String| format!("Cannot choose a file: {e}");
    let picked = tauri::async_runtime::spawn_blocking(move || dialog(app))
        .await
        .map_err(|e| failed(e.to_string()))?;
    let path = picked.map(FilePath::into_path).transpose();
    path.map_err(|e| failed(e.to_string()))
}

#[tauri::command]
pub async fn local_decks(
    app: AppHandle,
    state: State<'_, LocalState>,
    clock: Clock,
) -> Result<Vec<DeckSummary>, String> {
    with_collection(&app, &state, move |collection| collection.decks(clock)).await
}

/// Asks for an exchange archive and adds it. `None` when the user cancels.
#[tauri::command]
pub async fn local_import(
    app: AppHandle,
    state: State<'_, LocalState>,
) -> Result<Option<LocalImport>, String> {
    let picked = pick(&app, |app| {
        app.dialog()
            .file()
            .set_title("Add an exchange archive")
            .add_filter("Exchange archive", &["zip"])
            .blocking_pick_file()
    });
    let Some(path) = picked.await? else {
        return Ok(None);
    };
    let added = with_collection(&app, &state, move |collection| import(collection, &path));
    added.await.map(Some)
}

#[tauri::command]
pub async fn local_next(
    app: AppHandle,
    state: State<'_, LocalState>,
    deck: String,
    clock: Clock,
) -> Result<LocalStudy, String> {
    with_collection(&app, &state, move |collection| {
        study(collection, &deck, clock)
    })
    .await
}

/// Saves an answer. `event` identifies it, so that a retry counts once.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn local_answer(
    app: AppHandle,
    state: State<'_, LocalState>,
    event: String,
    card_id: i64,
    version: i64,
    rating: u8,
    taken_ms: u32,
    clock: Clock,
) -> Result<(), String> {
    let rating = Rating::from_number(rating).ok_or("Invalid rating")?;
    with_collection(&app, &state, move |collection| {
        collection.answer(&event, (card_id, version), rating, taken_ms, clock)
    })
    .await
}

/// Base64 contents of a file the card uses; `None` when it has none.
#[tauri::command]
pub async fn local_media(
    app: AppHandle,
    state: State<'_, LocalState>,
    card_id: i64,
    name: String,
) -> Result<Option<String>, String> {
    with_collection(&app, &state, move |collection| {
        let file = collection.file(card_id, &name)?;
        Ok(file.map(|bytes| STANDARD.encode(bytes)))
    })
    .await
}

/// Asks where to save a copy and writes it. `None` when the user cancels.
#[tauri::command]
pub async fn local_back_up(
    app: AppHandle,
    state: State<'_, LocalState>,
    name: String,
) -> Result<Option<String>, String> {
    let picked = pick(&app, move |app| {
        app.dialog()
            .file()
            .set_title("Save a copy of the local decks")
            .set_file_name(name)
            .add_filter("Ankiniki collection", &["db"])
            .blocking_save_file()
    });
    let Some(path) = picked.await? else {
        return Ok(None);
    };
    let written = path.to_string_lossy().into_owned();
    with_collection(&app, &state, move |collection| collection.back_up(&path)).await?;
    Ok(Some(written))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::archive_import::tests::temp_zip;
    use tempfile::tempdir;

    #[test]
    fn studies_an_imported_archive_as_the_renderer_expects() {
        let folder = tempdir().unwrap();
        let mut collection = Collection::open(&folder.path().join("local.db")).unwrap();
        let zip = temp_zip();
        let added = serde_json::to_value(import(&mut collection, zip.path()).unwrap()).unwrap();
        assert_eq!(added["added"], 3);
        assert_eq!(added["older"], 0);

        let clock: Clock = serde_json::from_value(json!({
            "now": 1_798_200_000_000_i64, "utcOffset": 540
        }))
        .unwrap();
        let next = study(&collection, "Programming::Rust", clock).unwrap();
        let next = serde_json::to_value(next).unwrap();
        assert_eq!(
            next["left"],
            json!({ "new": 1, "learning": 0, "review": 0 })
        );
        let card = &next["card"];
        assert_eq!(card["state"], "new");
        assert_eq!(card["due"][0], json!({ "minutes": 1 }));
        assert_eq!(card["fields"]["Code"]["order"], 1);
        assert_eq!(card["sounds"]["answer"], json!(["cue.wav"]));
        let answer = card["answer"].as_str().unwrap();
        assert!(answer.contains("[anki:play:a:0]"), "{answer}");
        let id = card["cardId"].as_i64().unwrap();
        assert!(collection.file(id, "cue.wav").unwrap().is_some());

        assert!(import(&mut collection, &folder.path().join("local.db")).is_err());
        let summary = serde_json::to_value(collection.decks(clock).unwrap()).unwrap();
        assert_eq!(
            summary[0],
            json!({ "name": "Programming", "cards": 4, "new": 3, "learning": 0, "review": 0 })
        );
    }
}
