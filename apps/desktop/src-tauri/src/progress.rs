//! A local profile, keyed by exact package and revision. Never write into a lesson.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{ErrorKind, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};
use tempfile::NamedTempFile;

const ERROR: &str = "progress";
const MAX_BYTES: usize = 16 * 1024 * 1024;
static WRITER: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Progress {
    version: u32,
    package_id: String,
    revision: u64,
    runs: Vec<Run>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Run {
    keys: Vec<String>,
    attempts: Vec<Attempt>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Attempt {
    rating: Rating,
    recorded_at: String,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Rating {
    Recalled,
    Unsure,
    Again,
}

#[derive(Serialize)]
pub struct Snapshot {
    token: String,
    progress: Progress,
}

pub(crate) fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}

/// Replaces `file` in one step, so a failed write leaves the old content.
pub(crate) fn write_atomic(file: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let dir = file.parent().ok_or(ErrorKind::InvalidInput)?;
    fs::create_dir_all(dir)?;
    let mut tmp = NamedTempFile::new_in(dir)?;
    tmp.write_all(bytes)?;
    tmp.as_file().sync_all()?;
    tmp.persist(file)?;
    Ok(())
}

fn path(dir: &Path, package: &str, revision: u64) -> PathBuf {
    dir.join(format!("{}-r{revision}.json", digest(package.as_bytes())))
}

fn load(file: &Path) -> Result<Option<Snapshot>, &'static str> {
    match fs::symlink_metadata(file) {
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Ok(meta) if meta.is_file() && meta.len() <= MAX_BYTES as u64 => (),
        _ => return Err(ERROR),
    }
    let bytes = fs::read(file).map_err(|_| ERROR)?;
    let progress: Progress = serde_json::from_slice(&bytes).map_err(|_| ERROR)?;
    if progress.version != 1 {
        return Err(ERROR);
    }
    Ok(Some(Snapshot {
        token: digest(&bytes),
        progress,
    }))
}

fn save(dir: &Path, progress: &Progress, token: Option<String>) -> Result<String, &'static str> {
    let _guard = WRITER.lock().map_err(|_| ERROR)?;
    let file = path(dir, &progress.package_id, progress.revision);
    // Reject stale views and preserve unreadable history for recovery.
    if progress.version != 1 || load(&file)?.map(|s| s.token) != token {
        return Err(ERROR);
    }
    let bytes = serde_json::to_vec(progress).map_err(|_| ERROR)?;
    if bytes.len() > MAX_BYTES {
        return Err(ERROR);
    }
    write_atomic(&file, &bytes).map_err(|_| ERROR)?;
    Ok(digest(&bytes))
}

fn profile(app: &AppHandle) -> Result<PathBuf, &'static str> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|_| ERROR)?
        .join("practice/local"))
}

#[tauri::command]
pub async fn load_progress(
    app: AppHandle,
    package_id: String,
    revision: u64,
) -> Result<Option<Snapshot>, &'static str> {
    let file = path(&profile(&app)?, &package_id, revision);
    tauri::async_runtime::spawn_blocking(move || load(&file))
        .await
        .map_err(|_| ERROR)?
}

#[tauri::command]
pub async fn save_progress(
    app: AppHandle,
    progress: Progress,
    token: Option<String>,
) -> Result<String, &'static str> {
    let dir = profile(&app)?;
    tauri::async_runtime::spawn_blocking(move || save(&dir, &progress, token))
        .await
        .map_err(|_| ERROR)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use tempfile::tempdir;

    #[test]
    fn round_trip_is_revision_scoped_atomic_and_does_not_reset_on_failure() {
        let dir = tempdir().unwrap();
        let root = dir.path();
        let data = json!({"version":1,"packageId":"demo","revision":1,"runs":[
            {"keys":["demo/a/question","demo/b/listen"],"attempts":[{"rating":"again","recordedAt":"2026-10-15T00:00:00.000Z"}]}
        ]});
        let progress = serde_json::from_value(data.clone()).unwrap();
        let file = path(root, "demo", 1);
        let token = save(root, &progress, None).unwrap();
        let snapshot = load(&file).unwrap().unwrap();
        assert_eq!(snapshot.token, token);
        assert_eq!(serde_json::to_value(snapshot.progress).unwrap(), data);
        assert!(load(&path(root, "demo", 2)).unwrap().is_none());
        assert!(load(&path(root, "Demo", 1)).unwrap().is_none());
        assert!(save(root, &progress, None).is_err());
        save(root, &progress, Some(token)).unwrap();
        assert!(save(&file, &progress, None).is_err());
        fs::write(&file, "corrupt").unwrap();
        assert!(load(&file).is_err());
        assert!(save(root, &progress, None).is_err());
        assert_eq!(fs::read_to_string(file).unwrap(), "corrupt");
    }
}
