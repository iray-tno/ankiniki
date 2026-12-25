//! Imports an exchange archive in two steps. The preview verifies the zip,
//! reads Anki and plans with `ankiniki-core`; it writes nothing. Applying does
//! the same again and writes only if the previewed plan still holds. Notes that
//! already exist block an import, or are brought up to date in update mode.

use std::fs::File;
use std::io::{Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use ankiniki_core::anki_connect::{
    apply_import, apply_update, plan_import_with, plan_update_with, AnkiClient, UpdateResult,
    APPLY_ACTIONS,
};
use ankiniki_core::archive::{read_archive_files, Archive, ArchiveFiles, Manifest};
use ankiniki_core::update_plan::UpdatePlan;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::{update_records, SettingsState};

/// Same limit as the CLI, applied to the zip and to its unpacked contents.
pub(crate) const MAX_ARCHIVE_BYTES: u64 = 1024 * 1024 * 1024;

/// What to do with notes that already exist in Anki.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportMode {
    /// Update them. Otherwise they block the import as duplicates.
    update: bool,
    /// Also overwrite notes edited in Anki after the archive was created.
    overwrite_newer: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchivePreview {
    /// Names this preview when asking to apply it.
    id: u64,
    file_name: String,
    created_at: String,
    generator: String,
    source_decks: Vec<String>,
    mode: ImportMode,
    /// Without update mode, only its `create` part is used.
    plan: UpdatePlan,
}

/// What the user was shown. The archive itself is read again when applying:
/// it can be large, and the manifest holds the SHA-256 of every file in it.
#[derive(Debug, Clone)]
struct Previewed {
    id: u64,
    path: PathBuf,
    url: String,
    manifest: Manifest,
    mode: ImportMode,
    plan: UpdatePlan,
}

/// The preview on screen, if it has not been applied.
#[derive(Default)]
pub struct ImportState(Mutex<Option<Previewed>>);

impl ImportState {
    fn set(&self, previewed: Option<Previewed>) -> Result<(), String> {
        *self.0.lock().map_err(|e| format!("Mutex poisoned: {e}"))? = previewed;
        Ok(())
    }

    /// The notes in Anki that applying the preview would change.
    pub(crate) fn updated_notes(&self, id: u64) -> Result<Vec<i64>, String> {
        let current = self.0.lock().map_err(|e| format!("Mutex poisoned: {e}"))?;
        let shown = current.as_ref().filter(|shown| shown.id == id);
        let shown = shown.ok_or("This preview is no longer current. Open the archive again.")?;
        let updates = shown.plan.updates.iter();
        Ok(updates.map(|update| update.target_note_id).collect())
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
    Applied { result: UpdateResult },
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

pub(crate) fn read_archive(path: &Path) -> Result<Archive, String> {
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

async fn read_in_background(path: PathBuf) -> Result<Archive, String> {
    tauri::async_runtime::spawn_blocking(move || read_archive(&path))
        .await
        .map_err(|e| format!("Cannot open the archive: {e}"))?
}

pub(crate) fn anki_url(settings: &SettingsState) -> Result<String, String> {
    let settings = settings
        .settings
        .lock()
        .map_err(|e| format!("Mutex poisoned: {e}"))?;
    Ok(settings.anki_connect_url.clone())
}

async fn plan(
    client: &AnkiClient,
    archive: &Archive,
    mode: ImportMode,
) -> Result<UpdatePlan, String> {
    if mode.update {
        return plan_update_with(client, archive, mode.overwrite_newer).await;
    }
    let create = plan_import_with(client, archive).await?;
    Ok(UpdatePlan {
        can_apply: create.can_apply,
        create,
        updates: Vec::new(),
        unchanged: Vec::new(),
        blocked: Vec::new(),
    })
}

async fn preview(
    path: PathBuf,
    url: String,
    mode: ImportMode,
) -> Result<(Previewed, Archive), String> {
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    let archive = read_in_background(path.clone()).await?;
    let plan = plan(&AnkiClient::new(url.clone()), &archive, mode).await?;
    let previewed = Previewed {
        id: NEXT_ID.fetch_add(1, Ordering::Relaxed),
        path,
        url,
        manifest: archive.manifest.clone(),
        mode,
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
            source_decks: manifest.source.decks().to_vec(),
            mode: self.mode,
            plan: self.plan.clone(),
        }
    }
}

/// Where to record what updates replace, and the time to file it under.
struct Records<'a> {
    folder: &'a Path,
    now: &'a str,
}

/// Applies `shown` if reading the archive and Anki at `url` again gives the
/// same plan. An error means that nothing was written.
async fn apply_previewed(
    shown: &Previewed,
    url: String,
    state: &ImportState,
    records: Records<'_>,
) -> Result<ArchiveImport, String> {
    let (current, archive) = preview(shown.path.clone(), url, shown.mode).await?;
    if current.url != shown.url || current.manifest != shown.manifest || current.plan != shown.plan
    {
        let preview = current.describe();
        state.set(Some(current))?;
        return Ok(ArchiveImport::Changed { preview });
    }
    if !current.plan.can_apply {
        return Err("This import plan has conflicts or blocked notes and cannot be applied".into());
    }
    if !current.plan.updates.is_empty() {
        let source = current.describe().file_name;
        update_records::save(records.folder, &current.plan.updates, source, records.now)?;
    }
    let client = AnkiClient::new(current.url);
    let result = if current.mode.update {
        apply_update(&client, &archive, &current.plan).await?
    } else {
        client
            .require_actions("apply an archive import", &APPLY_ACTIONS)
            .await?;
        UpdateResult {
            import: apply_import(&client, &archive, &current.plan.create).await,
            notes_updated: Vec::new(),
        }
    };
    Ok(ArchiveImport::Applied { result })
}

/// Plans the archive of `shown` again in another mode.
async fn replan(
    shown: &Previewed,
    url: String,
    mode: ImportMode,
    state: &ImportState,
) -> Result<ArchivePreview, String> {
    let (previewed, _) = preview(shown.path.clone(), url, mode).await?;
    let preview = previewed.describe();
    state.set(Some(previewed))?;
    Ok(preview)
}

/// Asks for a `.zip` and plans its import. `None` when the user cancels.
#[tauri::command]
pub async fn preview_archive_import(
    mode: ImportMode,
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
    let (previewed, _) = preview(path, url, mode).await?;
    let shown = previewed.describe();
    state.set(Some(previewed))?;
    Ok(Some(shown))
}

/// Plans the archive shown by the preview `id` in another mode. After an error
/// the old preview is still current.
#[tauri::command]
pub async fn replan_archive_import(
    id: u64,
    mode: ImportMode,
    settings: State<'_, SettingsState>,
    state: State<'_, ImportState>,
) -> Result<ArchivePreview, String> {
    let url = anki_url(&settings)?;
    let shown = state.take(id)?;
    let outcome = replan(&shown, url, mode, &state).await;
    if outcome.is_err() {
        state.set(Some(shown))?;
    }
    outcome
}

/// Imports the archive shown by the preview `id`. `now` is an ISO time in UTC.
#[tauri::command]
pub async fn apply_archive_import(
    app: AppHandle,
    id: u64,
    now: String,
    settings: State<'_, SettingsState>,
    state: State<'_, ImportState>,
) -> Result<ArchiveImport, String> {
    let url = anki_url(&settings)?;
    let folder = update_records::folder(&app)?;
    let records = Records {
        folder: &folder,
        now: &now,
    };
    let shown = state.take(id)?;
    let outcome = apply_previewed(&shown, url, &state, records).await;
    if outcome.is_err() {
        // Nothing was written, so the same preview may be tried again.
        state.set(Some(shown))?;
    }
    outcome
}

// Declared here, not in `tests`: there the path would start in a folder that
// does not exist, which only Windows accepts.
#[cfg(test)]
#[path = "../../../../crates/ankiniki-core/tests/support/fake_anki.rs"]
mod fake_anki;

#[cfg(test)]
pub(crate) mod tests {
    use super::fake_anki::fake_anki;
    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde_json::Value;
    use std::fs;
    use std::io::{Cursor, Write};
    use tempfile::NamedTempFile;
    use zip::write::SimpleFileOptions;

    /// With a throwaway folder for records.
    async fn apply_in_test(
        shown: &Previewed,
        url: String,
        state: &ImportState,
    ) -> Result<ArchiveImport, String> {
        let folder = tempfile::tempdir().unwrap();
        let records = Records {
            folder: folder.path(),
            now: "2026-12-25T01:02:03.456Z",
        };
        apply_previewed(shown, url, state, records).await
    }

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

    #[test]
    fn reads_zips_within_the_unpacked_limit() {
        assert_eq!(fixture().notes.len(), 3);
        let small = read_zip(Cursor::new(fixture_zip()), 100).unwrap_err();
        assert!(small.contains("larger than 100 bytes"), "{small}");
        let text = read_zip(Cursor::new(b"not a zip".to_vec()), 100).unwrap_err();
        assert!(text.contains("Not a readable zip"), "{text}");
    }

    pub(crate) fn temp_zip() -> NamedTempFile {
        let mut file = NamedTempFile::new().unwrap();
        file.write_all(&fixture_zip()).unwrap();
        file
    }

    async fn show(zip: &NamedTempFile, url: &str) -> Previewed {
        show_in(zip, url, ImportMode::default()).await
    }

    async fn show_in(zip: &NamedTempFile, url: &str, mode: ImportMode) -> Previewed {
        let shown = preview(zip.path().into(), url.into(), mode).await;
        shown.unwrap().0
    }

    /// An Anki holding the fixture.
    pub(crate) async fn filled_anki() -> (mockito::ServerGuard, fake_anki::Shared) {
        let (server, anki) = fake_anki().await;
        let zip = temp_zip();
        let shown = show(&zip, &server.url()).await;
        let applied = apply_in_test(&shown, shown.url.clone(), &ImportState::default()).await;
        let ArchiveImport::Applied { result } = applied.unwrap() else {
            panic!("not applied");
        };
        assert_eq!(result.import.failure, None);
        (server, anki)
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
        refused(apply_in_test(&other_file, shown.url.clone(), &state).await);
        // Another Anki, even with the same plan.
        let mut other_anki = shown.clone();
        other_anki.url = "http://elsewhere".into();
        refused(apply_in_test(&other_anki, shown.url.clone(), &state).await);
        // Another plan: a conflicting file appeared.
        let svg = STANDARD.encode("<svg/>");
        anki.lock().unwrap().media.insert("diagram.svg".into(), svg);
        let new = refused(apply_in_test(&shown, shown.url.clone(), &state).await);
        assert!(!new.plan.can_apply);

        // The new preview replaces the old one, and its plan is refused.
        assert!(state.take(shown.id).is_err());
        let new = state.take(new.id).unwrap();
        assert!(state.take(new.id).is_err());
        let error = apply_in_test(&new, new.url.clone(), &state)
            .await
            .unwrap_err();
        assert!(error.contains("cannot be applied"), "{error}");
        assert!(anki.lock().unwrap().writes.is_empty());
    }

    #[tokio::test]
    async fn updates_only_in_update_mode_and_as_previewed() {
        let (server, anki) = filled_anki().await;
        let zip = temp_zip();
        let state = ImportState::default();
        let update = ImportMode {
            update: true,
            overwrite_newer: false,
        };
        let back = |text: &str| {
            anki.lock().unwrap().notes[0]["fields"]["Back"] = text.into();
        };
        back("old back");
        anki.lock().unwrap().writes.clear();

        // The existing notes block a plain import, and changing the mode helps.
        let shown = show(&zip, &server.url()).await;
        assert!(!shown.plan.can_apply);
        let url = server.url();
        let preview = replan(&shown, url.clone(), update, &state).await.unwrap();
        assert_eq!(preview.mode, update);
        assert!(preview.plan.can_apply);
        assert_eq!(preview.plan.updates[0].fields[0].before, "old back");

        // Text typed after the preview is shown before it is replaced.
        let shown = state.take(preview.id).unwrap();
        back("typed meanwhile");
        let Ok(ArchiveImport::Changed { preview }) =
            apply_in_test(&shown, url.clone(), &state).await
        else {
            panic!("not refused");
        };
        assert_eq!(preview.mode, update);
        assert_eq!(preview.plan.updates[0].fields[0].before, "typed meanwhile");
        assert!(anki.lock().unwrap().writes.is_empty());

        let shown = state.take(preview.id).unwrap();
        // Nothing is replaced unless the old text could be saved.
        let folder = tempfile::tempdir().unwrap();
        let file = folder.path().join("file");
        fs::write(&file, "").unwrap();
        let records = |folder| Records {
            folder,
            now: "2026-12-25T01:02:03.456Z",
        };
        let error = apply_previewed(&shown, url.clone(), &state, records(&file)).await;
        assert!(error.unwrap_err().contains("could not be saved"));
        assert!(anki.lock().unwrap().writes.is_empty());

        let applied = apply_previewed(&shown, url, &state, records(folder.path())).await;
        let saved = folder.path().join("2026-12-25T01-02-03.456Z.json");
        assert!(fs::read_to_string(saved)
            .unwrap()
            .contains("typed meanwhile"));
        let Ok(ArchiveImport::Applied { result }) = applied else {
            panic!("not applied");
        };
        assert_eq!(result.import.failure, None);
        assert_eq!(result.notes_updated.len(), 1);
        assert_eq!(anki.lock().unwrap().writes, ["updateNoteFields"]);
        let archived = fixture().notes[0].fields.0["Back"].clone();
        assert_eq!(anki.lock().unwrap().notes[0]["fields"]["Back"], archived);
    }

    #[tokio::test]
    async fn writes_nothing_without_the_apply_actions() {
        let (server, anki) = fake_anki().await;
        let zip = temp_zip();
        let shown = show(&zip, &server.url()).await;
        anki.lock().unwrap().unsupported = Some("changeDeck");
        let error = apply_in_test(&shown, shown.url.clone(), &ImportState::default())
            .await
            .unwrap_err();
        assert!(error.contains("cannot apply an archive import"), "{error}");
        assert!(error.ends_with("changeDeck"), "{error}");
        assert!(anki.lock().unwrap().writes.is_empty());
    }
}
