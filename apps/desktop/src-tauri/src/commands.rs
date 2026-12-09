use crate::{AppSettings, SettingsState, STUDY_SESSION_SIZE_RANGE};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager, State};

fn get_settings_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("Failed to get app config dir: {}", e))?;
    if !dir.exists() {
        fs::create_dir_all(&dir).map_err(|e| format!("Failed to create config dir: {}", e))?;
    }
    Ok(dir.join("settings.json"))
}

pub fn load_settings(app: &AppHandle) -> AppSettings {
    if let Ok(path) = get_settings_file_path(app) {
        if path.exists() {
            if let Ok(content) = fs::read_to_string(path) {
                if let Ok(settings) = serde_json::from_str::<AppSettings>(&content) {
                    return settings;
                }
            }
        }
    }
    AppSettings::default()
}

#[tauri::command]
pub fn get_settings(state: State<'_, SettingsState>) -> Result<AppSettings, String> {
    let settings = state
        .settings
        .lock()
        .map_err(|e| format!("Mutex poisoned: {}", e))?;
    Ok(settings.clone())
}

/// Returns `current` with the keys present in `update` applied, or an error
/// without changing anything if a value is invalid.
pub fn apply_settings_update(
    current: &AppSettings,
    update: &serde_json::Value,
) -> Result<AppSettings, String> {
    let mut next = current.clone();
    if let Some(url) = update.get("ankiConnectUrl").and_then(|v| v.as_str()) {
        next.anki_connect_url = url.to_string();
    }
    if let Some(theme) = update.get("theme").and_then(|v| v.as_str()) {
        if !matches!(theme, "light" | "dark" | "system") {
            return Err(format!("Unknown theme '{}'", theme));
        }
        next.theme = theme.to_string();
    }
    if let Some(size) = update.get("studySessionSize") {
        let size = size
            .as_u64()
            .and_then(|n| u32::try_from(n).ok())
            .filter(|n| STUDY_SESSION_SIZE_RANGE.contains(n))
            .ok_or_else(|| {
                format!(
                    "Cards per study session must be a whole number between {} and {}",
                    STUDY_SESSION_SIZE_RANGE.start(),
                    STUDY_SESSION_SIZE_RANGE.end()
                )
            })?;
        next.study_session_size = size;
    }
    Ok(next)
}

#[tauri::command]
pub fn set_settings(
    app: AppHandle,
    state: State<'_, SettingsState>,
    new_settings: serde_json::Value,
) -> Result<AppSettings, String> {
    let mut current = state
        .settings
        .lock()
        .map_err(|e| format!("Mutex poisoned: {}", e))?;
    let next = apply_settings_update(&current, &new_settings)?;

    let file_path = get_settings_file_path(&app)?;
    let serialized =
        serde_json::to_string_pretty(&next).map_err(|e| format!("Serialization error: {}", e))?;
    fs::write(file_path, serialized).map_err(|e| format!("Failed to write settings: {}", e))?;

    *current = next;
    Ok(current.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn applies_valid_updates() {
        let next = apply_settings_update(
            &AppSettings::default(),
            &json!({ "theme": "dark", "studySessionSize": 50, "ankiConnectUrl": "http://h:1" }),
        )
        .unwrap();
        assert_eq!(next.theme, "dark");
        assert_eq!(next.study_session_size, 50);
        assert_eq!(next.anki_connect_url, "http://h:1");
    }

    #[test]
    fn rejects_invalid_values_without_partial_changes() {
        let current = AppSettings::default();
        for update in [
            json!({ "theme": "dark", "studySessionSize": 0 }),
            json!({ "theme": "dark", "studySessionSize": 101 }),
            json!({ "theme": "dark", "studySessionSize": "20" }),
            json!({ "theme": "sepia" }),
        ] {
            assert!(
                apply_settings_update(&current, &update).is_err(),
                "{update}"
            );
        }
    }

    #[test]
    fn ignores_removed_keys() {
        let next = apply_settings_update(
            &AppSettings::default(),
            &json!({ "autoSync": false, "newCardsPerDay": 1 }),
        )
        .unwrap();
        assert_eq!(next, AppSettings::default());
    }
}
