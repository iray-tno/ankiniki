//! Tauri commands that talk to AnkiConnect directly (replacing the Express proxy).

use crate::SettingsState;
use ankiniki_core::anki_connect::{AnkiClient, AnkiError, DueCards};
use serde::Serialize;
use std::collections::HashMap;
use tauri::State;

/// Default number of due cards fetched per study session (matches the old `/api/study/due`).
const DEFAULT_DUE_LIMIT: usize = 20;

type CommandResult<T> = Result<T, String>;

fn to_message(error: AnkiError) -> String {
    error.to_string()
}

/// Builds a client for the AnkiConnect URL saved in the desktop settings.
fn client(state: &State<'_, SettingsState>) -> CommandResult<AnkiClient> {
    let settings = state
        .settings
        .lock()
        .map_err(|e| format!("Mutex poisoned: {}", e))?;
    Ok(AnkiClient::new(settings.anki_connect_url.clone()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatedNote {
    pub note_id: i64,
}

/// Returns the AnkiConnect version. `url` lets Settings test an unsaved URL.
#[tauri::command]
pub async fn anki_version(
    state: State<'_, SettingsState>,
    url: Option<String>,
) -> CommandResult<u32> {
    let client = match url {
        Some(url) if !url.trim().is_empty() => AnkiClient::new(url.trim()),
        _ => client(&state)?,
    };
    client.version().await.map_err(to_message)
}

#[tauri::command]
pub async fn list_decks(state: State<'_, SettingsState>) -> CommandResult<Vec<String>> {
    client(&state)?.deck_names().await.map_err(to_message)
}

#[tauri::command]
pub async fn create_deck(state: State<'_, SettingsState>, name: String) -> CommandResult<i64> {
    client(&state)?.create_deck(&name).await.map_err(to_message)
}

#[tauri::command]
pub async fn delete_deck(
    state: State<'_, SettingsState>,
    name: String,
    delete_cards: Option<bool>,
) -> CommandResult<()> {
    client(&state)?
        .delete_deck(&name, delete_cards.unwrap_or(false))
        .await
        .map_err(to_message)
}

#[tauri::command]
pub async fn add_card(
    state: State<'_, SettingsState>,
    deck_name: String,
    model_name: String,
    fields: HashMap<String, String>,
    tags: Option<Vec<String>>,
) -> CommandResult<CreatedNote> {
    let note_id = client(&state)?
        .add_note(&deck_name, &model_name, &fields, &tags.unwrap_or_default())
        .await
        .map_err(to_message)?;
    Ok(CreatedNote { note_id })
}

#[tauri::command]
pub async fn due_cards(
    state: State<'_, SettingsState>,
    deck: Option<String>,
    limit: Option<usize>,
) -> CommandResult<DueCards> {
    client(&state)?
        .due_cards(deck.as_deref(), limit.unwrap_or(DEFAULT_DUE_LIMIT))
        .await
        .map_err(to_message)
}

#[tauri::command]
pub async fn answer_card(
    state: State<'_, SettingsState>,
    card_id: i64,
    ease: u8,
) -> CommandResult<()> {
    client(&state)?
        .answer_card(card_id, ease)
        .await
        .map_err(to_message)
}

#[tauri::command]
pub async fn sync_anki(state: State<'_, SettingsState>) -> CommandResult<()> {
    client(&state)?.sync().await.map_err(to_message)
}
