//! Imports an exchange archive in two steps. The preview verifies the zip,
//! reads Anki and plans with `ankiniki-core`; it writes nothing. Applying does
//! the same again and writes only if the previewed plan still holds.

use std::fs::File;
use std::io::{Read, Seek};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;

use ankiniki_core::anki_connect::{
    apply_import, plan_import_with, AnkiClient, ImportResult, APPLY_ACTIONS,
};
use ankiniki_core::archive::{read_archive_files, Archive, ArchiveFiles, Manifest};
use ankiniki_core::import_plan::ImportPlan;
use serde::Serialize;
use tauri::{AppHandle, State};
use tauri_plugin_dialog::DialogExt;

use crate::SettingsState;

/// Same limit as the CLI, applied to the zip and to its unpacked contents.
pub(crate) const MAX_ARCHIVE_BYTES: u64 = 1024 * 1024 * 1024;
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

async fn preview(path: PathBuf, url: String) -> Result<(Previewed, Archive), String> {
    static NEXT_ID: AtomicU64 = AtomicU64::new(1);
    let archive = read_in_background(path.clone()).await?;
    let plan = plan_import_with(&AnkiClient::new(url.clone()), &archive).await?;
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
    client
        .require_actions("apply an archive import", &APPLY_ACTIONS)
        .await?;
    Ok(ArchiveImport::Applied {
        result: apply_import(&client, &archive, &current.plan).await,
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

    fn temp_zip() -> NamedTempFile {
        let mut file = NamedTempFile::new().unwrap();
        file.write_all(&fixture_zip()).unwrap();
        file
    }

    async fn show(zip: &NamedTempFile, url: &str) -> Previewed {
        preview(zip.path().into(), url.into()).await.unwrap().0
    }

    /// An Anki holding the fixture.
    pub(crate) async fn filled_anki() -> (mockito::ServerGuard, fake_anki::Shared) {
        let (server, anki) = fake_anki().await;
        let zip = temp_zip();
        let shown = show(&zip, &server.url()).await;
        let applied = apply_previewed(&shown, shown.url.clone(), &ImportState::default()).await;
        let ArchiveImport::Applied { result } = applied.unwrap() else {
            panic!("not applied");
        };
        assert_eq!(result.failure, None);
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
