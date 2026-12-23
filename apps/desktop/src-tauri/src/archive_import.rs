//! Imports an exchange archive in two steps. The preview verifies the zip,
//! reads Anki and plans with `ankiniki-core`; it writes nothing. Applying does
//! the same again and writes only if the previewed plan still holds.

use std::fs::File;
use std::io::{Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use ankiniki_core::archive::{read_archive_files, Archive, ArchiveFiles, Manifest};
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
use crate::archive_apply::{apply, ImportResult, APPLY_ACTIONS};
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
    /// Names this preview when asking to apply it.
    id: u64,
    file_name: String,
    created_at: String,
    generator: String,
    source_decks: Vec<String>,
    plan: ImportPlan,
}

/// What the user was shown. The archive itself is read again when applying:
/// it can be large, and the manifest holds the SHA-256 of every file in it.
#[derive(Debug, Clone)]
struct Previewed {
    id: u64,
    path: PathBuf,
    url: String,
    manifest: Manifest,
    plan: ImportPlan,
}

/// The preview on screen, if it has not been applied.
#[derive(Default)]
pub struct ImportState(Mutex<Option<Previewed>>);

impl ImportState {
    fn set(&self, previewed: Option<Previewed>) -> Result<(), String> {
        *self.0.lock().map_err(|e| format!("Mutex poisoned: {e}"))? = previewed;
        Ok(())
    }

    /// Takes the preview so that a second request cannot apply it again.
    fn take(&self, id: u64) -> Result<Previewed, String> {
        let mut current = self.0.lock().map_err(|e| format!("Mutex poisoned: {e}"))?;
        match current.take() {
            Some(previewed) if previewed.id == id => Ok(previewed),
            other => {
                *current = other;
                Err("This preview is no longer current. Open the archive again.".into())
            }
        }
    }
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "kebab-case")]
pub enum ArchiveImport {
    /// Writing started; `result.failure` tells whether it finished.
    Applied { result: ImportResult },
    /// Something changed since the preview. Nothing was written.
    Changed { preview: ArchivePreview },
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

async fn require_actions(
    client: &AnkiClient,
    purpose: &str,
    actions: &[&str],
) -> Result<(), String> {
    let supported: Reflection = client
        .request(
            "apiReflect",
            json!({ "scopes": ["actions"], "actions": actions }),
            DEFAULT_TIMEOUT,
        )
        .await
        .map_err(|e| e.to_string())?;
    let unsupported: Vec<_> = actions
        .iter()
        .copied()
        .filter(|action| !supported.actions.iter().any(|a| a == action))
        .collect();
    if unsupported.is_empty() {
        return Ok(());
    }
    Err(format!(
        "This AnkiConnect cannot {purpose} an archive import. Update the AnkiConnect add-on. Unsupported actions: {}",
        unsupported.join(", ")
    ))
}

async fn plan(client: &AnkiClient, archive: &Archive) -> Result<ImportPlan, String> {
    let describe = |e: AnkiError| e.to_string();
    require_actions(client, "plan", &PLAN_ACTIONS).await?;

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

async fn read_in_background(path: PathBuf) -> Result<Archive, String> {
    tauri::async_runtime::spawn_blocking(move || read_archive(&path))
        .await
        .map_err(|e| format!("Cannot open the archive: {e}"))?
}

fn anki_url(settings: &SettingsState) -> Result<String, String> {
    let settings = settings
        .settings
        .lock()
        .map_err(|e| format!("Mutex poisoned: {e}"))?;
    Ok(settings.anki_connect_url.clone())
}

async fn preview(path: PathBuf, url: String) -> Result<(Previewed, Archive), String> {
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    let archive = read_in_background(path.clone()).await?;
    let plan = plan(&AnkiClient::new(url.clone()), &archive).await?;
    let previewed = Previewed {
        id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
        path,
        url,
        manifest: archive.manifest.clone(),
        plan,
    };
    Ok((previewed, archive))
}

impl Previewed {
    fn describe(&self) -> ArchivePreview {
        let manifest = &self.manifest;
        ArchivePreview {
            id: self.id,
            file_name: self
                .path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            created_at: manifest.created_at.clone(),
            generator: format!("{} {}", manifest.generator.name, manifest.generator.version),
            source_decks: manifest.source.decks.clone(),
            plan: self.plan.clone(),
        }
    }
}

/// Applies `shown` if reading the archive and Anki at `url` again gives the
/// same plan. An error means that nothing was written.
async fn apply_previewed(
    shown: &Previewed,
    url: String,
    state: &ImportState,
) -> Result<ArchiveImport, String> {
    let (current, archive) = preview(shown.path.clone(), url).await?;
    if current.url != shown.url || current.manifest != shown.manifest || current.plan != shown.plan
    {
        let preview = current.describe();
        state.set(Some(current))?;
        return Ok(ArchiveImport::Changed { preview });
    }
    if !current.plan.can_apply {
        return Err("This import plan has conflicts or blocked notes and cannot be applied".into());
    }
    let client = AnkiClient::new(current.url);
    require_actions(&client, "apply", &APPLY_ACTIONS).await?;
    Ok(ArchiveImport::Applied {
        result: apply(&client, &archive, &current.plan).await,
    })
}

/// Asks for a `.zip` and plans its import. `None` when the user cancels.
#[tauri::command]
pub async fn preview_archive_import(
    app: AppHandle,
    settings: State<'_, SettingsState>,
    state: State<'_, ImportState>,
) -> Result<Option<ArchivePreview>, String> {
    let url = anki_url(&settings)?;
    let picked = tauri::async_runtime::spawn_blocking(move || {
        app.dialog()
            .file()
            .set_title("Open an exchange archive")
            .add_filter("Exchange archive", &["zip"])
            .blocking_pick_file()
    })
    .await
    .map_err(|e| format!("Cannot open the archive: {e}"))?;
    let Some(file) = picked else {
        return Ok(None);
    };
    let path = file
        .into_path()
        .map_err(|e| format!("Cannot open the archive: {e}"))?;
    state.set(None)?;
    let (previewed, _) = preview(path, url).await?;
    let shown = previewed.describe();
    state.set(Some(previewed))?;
    Ok(Some(shown))
}

/// Imports the archive shown by the preview `id`.
#[tauri::command]
pub async fn apply_archive_import(
    id: u64,
    settings: State<'_, SettingsState>,
    state: State<'_, ImportState>,
) -> Result<ArchiveImport, String> {
    let url = anki_url(&settings)?;
    let shown = state.take(id)?;
    let outcome = apply_previewed(&shown, url, &state).await;
    if outcome.is_err() {
        // Nothing was written, so the same preview may be tried again.
        state.set(Some(shown))?;
    }
    outcome
}

#[cfg(test)]
mod tests {
    use super::*;
    use ankiniki_core::archive::Card;
    use mockito::{Matcher, Mock, Server, ServerGuard};
    use std::collections::BTreeMap;
    use std::fs;
    use std::io::{Cursor, Write};
    use std::sync::Arc;
    use tempfile::NamedTempFile;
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

    /// Models, decks, media, notes and cards, with one card per template or
    /// cloze number and first-field duplicate checks.
    #[derive(Default)]
    struct FakeAnki {
        models: Vec<Value>,
        decks: Vec<String>,
        media: BTreeMap<String, String>,
        notes: Vec<Value>,
        /// (note index, ord, deck)
        cards: Vec<(usize, u64, String)>,
        writes: Vec<String>,
        unsupported: Option<&'static str>,
        /// An action to refuse, and how many calls to allow before that.
        refuse: Option<(&'static str, usize)>,
    }

    impl FakeAnki {
        fn is_duplicate(&self, note: &Value) -> bool {
            let model = self
                .models
                .iter()
                .find(|m| m["name"] == note["modelName"])
                .unwrap();
            let first = model["flds"][0]["name"].as_str().unwrap();
            self.notes.iter().any(|n| {
                n["modelName"] == note["modelName"] && n["fields"][first] == note["fields"][first]
            })
        }

        fn handle(&mut self, action: &str, params: &Value) -> Result<Value, String> {
            if APPLY_ACTIONS.contains(&action) && !action.ends_with("Info") {
                if let Some((refused, left)) = &mut self.refuse {
                    if *refused == action {
                        if *left == 0 {
                            return Err("collection is not available".into());
                        }
                        *left -= 1;
                    }
                }
                self.writes.push(action.into());
            }
            let text = |key: &str| params[key].as_str().unwrap().to_string();
            Ok(match action {
                "apiReflect" => {
                    let mut actions = params["actions"].as_array().unwrap().clone();
                    actions.retain(|a| a.as_str() != self.unsupported);
                    json!({ "scopes": ["actions"], "actions": actions })
                }
                "deckNames" => json!(self.decks),
                "modelNames" => self.models.iter().map(|m| m["name"].clone()).collect(),
                "findModelsByName" => {
                    let names = params["modelNames"].as_array().unwrap();
                    let found = self.models.iter().filter(|m| names.contains(&m["name"]));
                    found.cloned().collect()
                }
                "retrieveMediaFile" => match self.media.get(&text("filename")) {
                    Some(data) => json!(data),
                    None => json!(false),
                },
                "canAddNotes" => {
                    let notes = params["notes"].as_array().unwrap();
                    notes.iter().map(|n| !self.is_duplicate(n)).collect()
                }
                "createModel" => {
                    let fields = params["inOrderFields"].as_array().unwrap();
                    let templates = params["cardTemplates"].as_array().unwrap();
                    self.models.push(json!({
                        "name": params["modelName"],
                        "type": i32::from(params["isCloze"] == true),
                        "css": params["css"],
                        "flds": fields.iter().enumerate()
                            .map(|(ord, name)| json!({ "name": name, "ord": ord }))
                            .collect::<Vec<_>>(),
                        "tmpls": templates.iter().enumerate()
                            .map(|(ord, t)| json!({
                                "name": t["Name"], "ord": ord, "qfmt": t["Front"], "afmt": t["Back"]
                            }))
                            .collect::<Vec<_>>(),
                    }));
                    json!({})
                }
                "createDeck" => {
                    self.decks.push(text("deck"));
                    json!(1)
                }
                "storeMediaFile" => {
                    assert_eq!(params["deleteExisting"], false);
                    let mut name = text("filename");
                    if self.media.contains_key(&name) {
                        name += "-1";
                    }
                    self.media.insert(name.clone(), text("data"));
                    json!(name)
                }
                "addNote" => {
                    let note = &params["note"];
                    if self.is_duplicate(note) {
                        return Err("cannot create note because it is a duplicate".into());
                    }
                    let model = self.models.iter().find(|m| m["name"] == note["modelName"]);
                    let model = model.unwrap();
                    let fields = note["fields"].to_string();
                    let ords: Vec<u64> = if model["type"] == 1 {
                        (0..9)
                            .filter(|ord| fields.contains(&format!("{{{{c{}::", ord + 1)))
                            .collect()
                    } else {
                        (0..model["tmpls"].as_array().unwrap().len() as u64).collect()
                    };
                    let index = self.notes.len();
                    for ord in ords {
                        let deck = note["deckName"].as_str().unwrap().to_string();
                        self.cards.push((index, ord, deck));
                    }
                    self.notes.push(note.clone());
                    json!(index)
                }
                "notesInfo" => {
                    let note = params["notes"][0].as_u64().unwrap() as usize;
                    let cards: Vec<_> = (0..self.cards.len())
                        .filter(|card| self.cards[*card].0 == note)
                        .collect();
                    json!([{ "noteId": note, "cards": cards }])
                }
                "cardsInfo" => {
                    let ids = params["cards"].as_array().unwrap();
                    ids.iter()
                        .map(|id| json!({ "cardId": id, "ord": self.cards[id.as_u64().unwrap() as usize].1 }))
                        .collect()
                }
                "changeDeck" => {
                    for id in params["cards"].as_array().unwrap() {
                        self.cards[id.as_u64().unwrap() as usize].2 = text("deck");
                    }
                    Value::Null
                }
                other => return Err(format!("unsupported action {other}")),
            })
        }
    }

    type Shared = Arc<Mutex<FakeAnki>>;

    async fn fake_anki() -> (ServerGuard, Shared) {
        let anki = Shared::default();
        anki.lock().unwrap().decks.push("Default".into());
        let mut server = Server::new_async().await;
        let shared = anki.clone();
        server
            .mock("POST", "/")
            .with_body_from_request(move |request| {
                let body: Value = serde_json::from_slice(request.body().unwrap()).unwrap();
                let action = body["action"].as_str().unwrap();
                let answer = shared.lock().unwrap().handle(action, &body["params"]);
                let answer = match answer {
                    Ok(result) => json!({ "result": result, "error": null }),
                    Err(error) => json!({ "result": null, "error": error }),
                };
                answer.to_string().into_bytes()
            })
            .create_async()
            .await;
        (server, anki)
    }

    fn temp_zip() -> NamedTempFile {
        let mut file = NamedTempFile::new().unwrap();
        file.write_all(&fixture_zip()).unwrap();
        file
    }

    async fn show(zip: &NamedTempFile, url: &str) -> Previewed {
        preview(zip.path().into(), url.into()).await.unwrap().0
    }

    async fn result(shown: &Previewed) -> Value {
        let state = ImportState::default();
        match apply_previewed(shown, shown.url.clone(), &state).await {
            Ok(ArchiveImport::Applied { result }) => serde_json::to_value(result).unwrap(),
            other => panic!("not applied: {other:?}"),
        }
    }

    #[tokio::test]
    async fn imports_everything_into_an_empty_anki() {
        let (server, anki) = fake_anki().await;
        let zip = temp_zip();
        let shown = show(&zip, &server.url()).await;
        assert!(anki.lock().unwrap().writes.is_empty());
        let result = result(&shown).await;

        let archive = fixture();
        assert_eq!(result.get("failure"), None);
        assert_eq!(result["warnings"], json!([]));
        assert_eq!(result["cardsMoved"], 1);
        assert_eq!(result["mediaStored"].as_array().unwrap().len(), 3);
        {
            let anki = anki.lock().unwrap();
            for (index, note) in archive.notes.iter().enumerate() {
                assert_eq!(
                    result["notesAdded"][index],
                    json!({ "sourceNoteId": note.note_id, "noteId": index })
                );
                assert_eq!(anki.notes[index]["fields"], json!(note.fields));
                assert_eq!(anki.notes[index]["tags"], json!(note.tags));
            }
            let mut written: Vec<_> = anki
                .cards
                .iter()
                .map(|(note, ord, deck)| (archive.notes[*note].note_id, *ord, deck.clone()))
                .collect();
            let mut expected: Vec<_> = archive
                .cards
                .iter()
                .map(|c| (c.note_id, c.ord, c.deck_name.clone()))
                .collect();
            written.sort();
            expected.sort();
            assert_eq!(written, expected);
            // Writes are grouped: models, decks, media, then notes and moves.
            let mut order = anki.writes.clone();
            order.dedup();
            assert_eq!(
                order[..4],
                ["createModel", "createDeck", "storeMediaFile", "addNote"]
            );
        }

        // Everything written matches the archive, so only duplicates remain.
        let again = show(&zip, &server.url()).await.plan;
        assert!(again
            .models
            .iter()
            .all(|m| serde_json::to_value(m).unwrap()["action"] == "match"));
        assert_eq!(again.summary.media_identical, 3);
        assert_eq!(again.summary.notes_blocked, 3);
        assert!(!again.can_apply);
    }

    #[tokio::test]
    async fn stops_at_the_first_failed_write_and_reports_the_rest() {
        let (server, anki) = fake_anki().await;
        let zip = temp_zip();
        let shown = show(&zip, &server.url()).await;
        anki.lock().unwrap().refuse = Some(("addNote", 1));
        let result = result(&shown).await;
        let notes = fixture().notes;
        assert_eq!(
            result["failure"],
            json!({
                "step": "note",
                "item": format!("note {}", notes[1].note_id),
                "message": "AnkiConnect error: collection is not available",
            })
        );
        assert_eq!(result["modelsCreated"].as_array().unwrap().len(), 3);
        assert_eq!(result["notesAdded"].as_array().unwrap().len(), 1);
        assert_eq!(anki.lock().unwrap().notes.len(), 1);
    }

    #[tokio::test]
    async fn fails_when_media_appears_after_planning_and_warns_about_other_cards() {
        let (server, anki) = fake_anki().await;
        let zip = temp_zip();
        let shown = show(&zip, &server.url()).await;
        let client = AnkiClient::new(server.url());
        let mut archive = fixture();
        // The archive says a cloze note has a third card that Anki will not make.
        let cloze = archive.notes[1].note_id;
        archive.cards.push(Card {
            card_id: 1,
            note_id: cloze,
            ord: 2,
            deck_name: "Default".into(),
        });
        let applied = apply(&client, &archive, &shown.plan).await;
        assert_eq!(
            serde_json::to_value(applied).unwrap()["warnings"],
            json!([format!(
                "note {cloze}: Anki generated card ordinals [0, 1], archive has [0, 1, 2]"
            )])
        );

        *anki.lock().unwrap() = FakeAnki::default();
        let name = "diagram.svg";
        anki.lock().unwrap().media.insert(name.into(), "".into());
        let applied = serde_json::to_value(apply(&client, &archive, &shown.plan).await).unwrap();
        assert_eq!(applied["failure"]["item"], name);
        let message = applied["failure"]["message"].as_str().unwrap();
        assert!(message.contains("diagram.svg-1"), "{message}");
        assert_eq!(applied["notesAdded"], json!([]));
        assert_eq!(anki.lock().unwrap().media[name], "");
    }

    #[tokio::test]
    async fn writes_nothing_when_something_changed_since_the_preview() {
        let (server, anki) = fake_anki().await;
        let zip = temp_zip();
        let shown = show(&zip, &server.url()).await;
        let state = ImportState::default();
        let refused = |outcome| match outcome {
            Ok(ArchiveImport::Changed { preview }) => preview,
            other => panic!("not refused: {other:?}"),
        };

        // Another file, even with the same plan.
        let mut other_file = shown.clone();
        other_file.manifest.files[0].sha256 = "0".repeat(64);
        refused(apply_previewed(&other_file, shown.url.clone(), &state).await);
        // Another Anki, even with the same plan.
        let mut other_anki = shown.clone();
        other_anki.url = "http://elsewhere".into();
        refused(apply_previewed(&other_anki, shown.url.clone(), &state).await);
        // Another plan: a conflicting file appeared.
        let svg = STANDARD.encode("<svg/>");
        anki.lock().unwrap().media.insert("diagram.svg".into(), svg);
        let new = refused(apply_previewed(&shown, shown.url.clone(), &state).await);
        assert!(!new.plan.can_apply);

        // The new preview replaces the old one, and its plan is refused.
        assert!(state.take(shown.id).is_err());
        let new = state.take(new.id).unwrap();
        assert!(state.take(new.id).is_err());
        let error = apply_previewed(&new, new.url.clone(), &state)
            .await
            .unwrap_err();
        assert!(error.contains("cannot be applied"), "{error}");
        assert!(anki.lock().unwrap().writes.is_empty());
    }

    #[tokio::test]
    async fn writes_nothing_without_the_apply_actions() {
        let (server, anki) = fake_anki().await;
        let zip = temp_zip();
        let shown = show(&zip, &server.url()).await;
        anki.lock().unwrap().unsupported = Some("changeDeck");
        let error = apply_previewed(&shown, shown.url.clone(), &ImportState::default())
            .await
            .unwrap_err();
        assert!(error.contains("cannot apply an archive import"), "{error}");
        assert!(error.ends_with("changeDeck"), "{error}");
        assert!(anki.lock().unwrap().writes.is_empty());
    }
}
