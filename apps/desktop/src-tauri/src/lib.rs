pub mod anki_commands;
mod archive_export;
mod archive_import;
mod backup;
pub mod commands;
mod lesson;
mod local_study;
mod progress;
mod recent;
mod restore;
mod update_records;

use serde::{Deserialize, Serialize};
use std::sync::Mutex;
use tauri::{
    menu::{MenuBuilder, MenuItemBuilder, SubmenuBuilder},
    AppHandle, Emitter, Manager,
};

/// Cards fetched per study session; matches the `study_cards` limit range.
pub const STUDY_SESSION_SIZE_RANGE: std::ops::RangeInclusive<u32> = 1..=100;

/// Persisted desktop settings. Unknown keys from older versions (`autoSync`,
/// `newCardsPerDay`, `reviewCardsPerDay`) are ignored, and missing keys fall
/// back to the defaults.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppSettings {
    pub anki_connect_url: String,
    /// `light`, `dark` or `system`.
    pub theme: String,
    pub study_session_size: u32,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            anki_connect_url: "http://localhost:8765".to_string(),
            theme: "system".to_string(),
            study_session_size: 20,
        }
    }
}

pub struct SettingsState {
    pub settings: Mutex<AppSettings>,
}

fn setup_menu(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let file_menu = SubmenuBuilder::new(app, "File")
        .item(
            &MenuItemBuilder::with_id("menu-new-card", "New Card")
                .accelerator("CmdOrCtrl+N")
                .build(app)?,
        )
        .separator()
        .quit()
        .build()?;

    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .undo()
        .redo()
        .separator()
        .cut()
        .copy()
        .paste()
        .select_all()
        .build()?;

    let study_menu = SubmenuBuilder::new(app, "Study")
        .item(
            &MenuItemBuilder::with_id("menu-review", "Review Cards")
                .accelerator("CmdOrCtrl+Shift+Enter")
                .build(app)?,
        )
        .item(
            &MenuItemBuilder::with_id("menu-sync", "Sync with Anki")
                .accelerator("CmdOrCtrl+Shift+Y")
                .build(app)?,
        )
        .build()?;

    let help_menu = SubmenuBuilder::new(app, "Help")
        .item(&MenuItemBuilder::with_id("menu-about", "About Ankiniki").build(app)?)
        .build()?;

    let menu = MenuBuilder::new(app)
        .items(&[&file_menu, &edit_menu, &study_menu, &help_menu])
        .build()?;

    app.set_menu(menu)?;

    app.on_menu_event(move |app_handle, event| {
        let id = event.id().as_ref();
        match id {
            "menu-new-card" => {
                let _ = app_handle.emit("menu-new-card", ());
            }
            "menu-review" => {
                let _ = app_handle.emit("menu-review", ());
            }
            "menu-sync" => {
                let _ = app_handle.emit("menu-sync", ());
            }
            "menu-about" => {
                let _ = app_handle.emit("menu-about", ());
            }
            _ => {}
        }
    });

    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_log::Builder::default().build())
        .plugin(tauri_plugin_dialog::init())
        .manage(archive_import::ImportState::default())
        .manage(restore::RestoreState::default())
        .manage(local_study::LocalState::default())
        .setup(|app| {
            let initial_settings = commands::load_settings(app.handle());
            app.manage(SettingsState {
                settings: Mutex::new(initial_settings),
            });
            if let Err(e) = setup_menu(app.handle()) {
                eprintln!("Failed to setup menu: {}", e);
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_settings,
            commands::set_settings,
            lesson::open_lesson,
            recent::list_recent_lessons,
            recent::open_recent_lesson,
            recent::forget_recent_lesson,
            progress::load_progress,
            progress::save_progress,
            archive_export::export_archive,
            backup::back_up_deck,
            backup::back_up_previewed_notes,
            restore::preview_restore,
            restore::apply_restore,
            restore::open_restore_in_anki,
            archive_import::preview_archive_import,
            archive_import::replan_archive_import,
            archive_import::apply_archive_import,
            local_study::local_decks,
            local_study::local_import,
            local_study::local_next,
            local_study::local_answer,
            local_study::local_media,
            local_study::local_back_up,
            update_records::list_updates,
            update_records::preview_update_undo,
            update_records::undo_update,
            anki_commands::anki_version,
            anki_commands::list_decks,
            anki_commands::create_deck,
            anki_commands::delete_deck,
            anki_commands::add_card,
            anki_commands::study_cards,
            anki_commands::answer_card,
            anki_commands::card_media,
            anki_commands::search_notes,
            anki_commands::edit_note,
            anki_commands::sync_anki
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_from_older_versions_keep_known_values() {
        let old = r#"{
            "ankiConnectUrl": "http://127.0.0.1:9999",
            "theme": "dark",
            "autoSync": false,
            "newCardsPerDay": 5,
            "reviewCardsPerDay": 300
        }"#;
        let settings: AppSettings = serde_json::from_str(old).unwrap();
        assert_eq!(
            settings,
            AppSettings {
                anki_connect_url: "http://127.0.0.1:9999".into(),
                theme: "dark".into(),
                study_session_size: 20,
            }
        );
    }

    #[test]
    fn settings_serialize_only_current_keys() {
        let value = serde_json::to_value(AppSettings::default()).unwrap();
        let mut keys: Vec<_> = value.as_object().unwrap().keys().cloned().collect();
        keys.sort();
        assert_eq!(keys, ["ankiConnectUrl", "studySessionSize", "theme"]);
    }
}
