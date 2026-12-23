//! Previews an exchange archive import: verify the zip, read Anki, plan with
//! `ankiniki-core`. Only read actions are sent; nothing is written.

use std::fs::File;
use std::io::{Read, Seek};
use std::path::Path;
use std::time::Duration;

use ankiniki_core::archive::{read_archive_files, Archive, ArchiveFiles};
use ankiniki_core::import_plan::{
    notes_to_check, plan_import, ImportPlan, ModelDefinition, TargetState,
};
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::anki::{AnkiClient, AnkiError, DEFAULT_TIMEOUT};
use crate::SettingsState;

/// Same limit as the CLI, applied to the zip and to its unpacked contents.
const MAX_ARCHIVE_BYTES: u64 = 1024 * 1024 * 1024;
/// Media files and duplicate checks for many notes take longer than queries.
const READ_TIMEOUT: Duration = Duration::from_secs(60);

/// Matches `EXCHANGE_PLAN_ACTIONS` in `@ankiniki/shared`.
const PLAN_ACTIONS: [&str; 5] = [
    "deckNames",
    "modelNames",
    "findModelsByName",
    "retrieveMediaFile",
    "canAddNotes",
];

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivePreview {
    file_name: String,
    created_at: String,
    generator: String,
    source_decks: Vec<String>,
    plan: ImportPlan,
}

fn read_zip(source: impl Read + Seek, limit: u64) -> Result<ArchiveFiles, String> {
    let mut zip =
        zip::ZipArchive::new(source).map_err(|e| format!("Not a readable zip file: {e}"))?;
    let mut files = ArchiveFiles::new();
    let mut remaining = limit;
    for index in 0..zip.len() {
        let entry = zip
            .by_index(index)
            .map_err(|e| format!("Not a readable zip file: {e}"))?;
        if entry.is_dir() {
            continue;
        }
        let name = entry
            .name()
            .map_err(|e| format!("Not a readable zip file: {e}"))?
            .into_owned();
        let mut bytes = Vec::new();
        // The declared size is not trusted; stop once the limit is passed.
        entry
            .take(remaining + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| format!("Cannot unpack \"{name}\": {e}"))?;
        remaining = remaining
            .checked_sub(bytes.len() as u64)
            .ok_or_else(|| format!("Archive contents are larger than {limit} bytes"))?;
        files.insert(name, bytes);
    }
    Ok(files)
}

fn read_archive(path: &Path) -> Result<Archive, String> {
    let file = File::open(path).map_err(|e| format!("Cannot open the archive: {e}"))?;
    let size = file
        .metadata()
        .map_err(|e| format!("Cannot open the archive: {e}"))?
        .len();
    if size > MAX_ARCHIVE_BYTES {
        return Err(format!(
            "Archive is {size} bytes; the limit is {MAX_ARCHIVE_BYTES}"
        ));
    }
    read_archive_files(&read_zip(file, MAX_ARCHIVE_BYTES)?).map_err(|e| e.to_string())
}

#[derive(Deserialize)]
struct Reflection {
    actions: Vec<String>,
}

/// `retrieveMediaFile` answers base64 text, or `false` for a missing file.
fn media_sha256(name: &str, answer: Value) -> Result<Option<String>, AnkiError> {
    let invalid = || AnkiError::InvalidResponse(format!("media \"{name}\" is not base64 text"));
    match answer {
        Value::Bool(false) => Ok(None),
        Value::String(text) => {
            let bytes = STANDARD.decode(text).map_err(|_| invalid())?;
            Ok(Some(format!("{:x}", Sha256::digest(bytes))))
        }
        _ => Err(invalid()),
    }
}

async fn plan(client: &AnkiClient, archive: &Archive) -> Result<ImportPlan, String> {
    let describe = |e: AnkiError| e.to_string();
    let supported: Reflection = client
        .request(
            "apiReflect",
            json!({ "scopes": ["actions"], "actions": PLAN_ACTIONS }),
            DEFAULT_TIMEOUT,
        )
        .await
        .map_err(describe)?;
    let unsupported: Vec<_> = PLAN_ACTIONS
        .into_iter()
        .filter(|action| !supported.actions.iter().any(|a| a == action))
        .collect();
    if !unsupported.is_empty() {
        return Err(format!(
            "This AnkiConnect cannot plan an archive import. Update the AnkiConnect add-on. Unsupported actions: {}",
            unsupported.join(", ")
        ));
    }

    let mut target = TargetState {
        decks: client.deck_names().await.map_err(describe)?,
        ..TargetState::default()
    };
    let existing = client.model_names().await.map_err(describe)?;
    let shared: Vec<_> = archive
        .models
        .iter()
        .map(|model| &model.name)
        .filter(|name| existing.contains(name))
        .collect();
    if !shared.is_empty() {
        target.models = client
            .request::<Vec<ModelDefinition>>(
                "findModelsByName",
                json!({ "modelNames": shared }),
                DEFAULT_TIMEOUT,
            )
            .await
            .map_err(describe)?;
        // A listed model without a definition must not look like a new one.
        if let Some(name) = shared
            .iter()
            .find(|name| !target.models.iter().any(|m| m.name == ***name))
        {
            return Err(format!("Anki did not return the note type \"{name}\""));
        }
    }
    for media in &archive.media {
        let answer = client
            .request(
                "retrieveMediaFile",
                json!({ "filename": media.name }),
                READ_TIMEOUT,
            )
            .await
            .map_err(describe)?;
        target.media_sha256.insert(
            media.name.clone(),
            media_sha256(&media.name, answer).map_err(describe)?,
        );
    }
    let notes = notes_to_check(archive, &target);
    let addable: Vec<bool> = if notes.is_empty() {
        Vec::new()
    } else {
        client
            .request("canAddNotes", json!({ "notes": notes }), READ_TIMEOUT)
            .await
            .map_err(describe)?
    };
    plan_import(archive, &target, &addable).map_err(|e| e.to_string())
}

/// Asks for a `.zip` and plans its import. `None` when the user cancels.
#[tauri::command]
pub async fn preview_archive_import(
    app: AppHandle,
    state: State<'_, SettingsState>,
) -> Result<Option<ArchivePreview>, String> {
    let url = state
        .settings
        .lock()
        .map_err(|e| format!("Mutex poisoned: {e}"))?
        .anki_connect_url
        .clone();
    let picked = tauri::async_runtime::spawn_blocking(move || {
        let Some(file) = app
            .dialog()
            .file()
            .set_title("Open an exchange archive")
            .add_filter("Exchange archive", &["zip"])
            .blocking_pick_file()
        else {
            return Ok(None);
        };
        let path = file
            .into_path()
            .map_err(|e| format!("Cannot open the archive: {e}"))?;
        let name = path
            .file_name()
            .map(|name| name.to_string_lossy().into_owned())
            .unwrap_or_default();
        read_archive(&path).map(|archive| Some((name, archive)))
    })
    .await
    .map_err(|e| format!("Cannot open the archive: {e}"))??;
    let Some((file_name, archive)) = picked else {
        return Ok(None);
    };
    let plan = plan(&AnkiClient::new(url), &archive).await?;
    let manifest = archive.manifest;
    Ok(Some(ArchivePreview {
        file_name,
        created_at: manifest.created_at,
        generator: format!("{} {}", manifest.generator.name, manifest.generator.version),
        source_decks: manifest.source.decks,
        plan,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use mockito::{Matcher, Mock, Server, ServerGuard};
    use std::fs;
    use std::io::{Cursor, Write};
    use zip::write::SimpleFileOptions;

    fn exchange() -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../docs/examples/exchange")
    }

    fn json_file(path: &str) -> Value {
        serde_json::from_slice(&fs::read(exchange().join(path)).unwrap()).unwrap()
    }

    /// The basic fixture as a compressed zip, including a folder entry.
    fn fixture_zip() -> Vec<u8> {
        let mut zip = zip::ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default();
        zip.add_directory("media", options).unwrap();
        let manifest = json_file("basic-archive/expected/manifest.json");
        let listed = manifest["files"].as_array().unwrap();
        for path in listed
            .iter()
            .map(|file| file["path"].as_str().unwrap())
            .chain(["manifest.json"])
        {
            zip.start_file(path, options).unwrap();
            let file = exchange().join("basic-archive/expected").join(path);
            zip.write_all(&fs::read(file).unwrap()).unwrap();
        }
        zip.finish().unwrap().into_inner()
    }

    fn fixture() -> Archive {
        let files = read_zip(Cursor::new(fixture_zip()), MAX_ARCHIVE_BYTES).unwrap();
        read_archive_files(&files).unwrap()
    }

    async fn answer(server: &mut ServerGuard, request: Value, result: Value) -> Mock {
        server
            .mock("POST", "/")
            .match_body(Matcher::PartialJson(request))
            .with_body(json!({ "result": result, "error": null }).to_string())
            .expect(1)
            .create_async()
            .await
    }

    #[test]
    fn reads_zips_within_the_unpacked_limit() {
        assert_eq!(fixture().notes.len(), 3);
        let small = read_zip(Cursor::new(fixture_zip()), 100).unwrap_err();
        assert!(small.contains("larger than 100 bytes"), "{small}");
        let text = read_zip(Cursor::new(b"not a zip".to_vec()), 100).unwrap_err();
        assert!(text.contains("Not a readable zip"), "{text}");
    }

    /// Any request other than the mocked reads gets an error from mockito.
    #[tokio::test]
    async fn plans_from_anki_with_read_actions_only() {
        let scenario = json_file("import-plans/already-present.json");
        let expected = json_file("import-plans/expected/already-present.json");
        let target = &scenario["target"];
        let mut server = Server::new_async().await;
        let mut mocks = vec![
            answer(
                &mut server,
                json!({ "action": "apiReflect" }),
                json!({ "scopes": ["actions"], "actions": PLAN_ACTIONS }),
            )
            .await,
            answer(
                &mut server,
                json!({ "action": "deckNames" }),
                target["decks"].clone(),
            )
            .await,
            answer(
                &mut server,
                json!({ "action": "modelNames" }),
                json!(["Basic (and reversed card)", "Cloze", "日本語ノート", "Other"]),
            )
            .await,
            answer(
                &mut server,
                json!({ "action": "findModelsByName", "params": { "modelNames": ["Basic (and reversed card)", "Cloze", "日本語ノート"] } }),
                target["models"].clone(),
            )
            .await,
            answer(
                &mut server,
                json!({ "action": "canAddNotes", "params": { "notes": expected["canAddNotes"] } }),
                json!([true, true, false]),
            )
            .await,
        ];
        for (name, path) in target["media"].as_object().unwrap() {
            let bytes = fs::read(exchange().join(path.as_str().unwrap())).unwrap();
            mocks.push(
                answer(
                    &mut server,
                    json!({ "action": "retrieveMediaFile", "params": { "filename": name } }),
                    json!(STANDARD.encode(bytes)),
                )
                .await,
            );
        }

        let plan = plan(&AnkiClient::new(server.url()), &fixture())
            .await
            .unwrap();
        assert_eq!(serde_json::to_value(plan).unwrap(), expected["plan"]);
        for mock in mocks {
            mock.assert_async().await;
        }
    }

    #[tokio::test]
    async fn stops_before_reading_when_actions_are_unsupported() {
        let mut server = Server::new_async().await;
        let reflect = answer(
            &mut server,
            json!({ "action": "apiReflect" }),
            json!({ "scopes": ["actions"], "actions": ["deckNames", "modelNames"] }),
        )
        .await;
        let error = plan(&AnkiClient::new(server.url()), &fixture())
            .await
            .unwrap_err();
        assert!(
            error.ends_with("findModelsByName, retrieveMediaFile, canAddNotes"),
            "{error}"
        );
        reflect.assert_async().await;
    }

    #[test]
    fn tells_missing_media_from_unreadable_answers() {
        assert_eq!(media_sha256("a", json!(false)), Ok(None));
        assert_eq!(
            media_sha256("a", json!("")),
            Ok(Some(format!("{:x}", Sha256::digest(b""))))
        );
        for answer in [json!(null), json!(true), json!("%")] {
            assert!(media_sha256("a", answer).is_err());
        }
    }
}
