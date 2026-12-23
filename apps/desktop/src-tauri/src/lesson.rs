//! The renderer never supplies a filesystem path. Only return verified snapshots.
use base64::{engine::general_purpose::STANDARD, Engine};
use cap_std::{ambient_authority, fs::Dir};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{io::Read, path::Path};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;

const MANIFEST_LIMIT: u64 = 4 * 1024 * 1024;
const AUDIO_LIMIT: u64 = 32 * 1024 * 1024;
const MANIFEST: &str = "manifest";
const ASSET: &str = "asset";

#[derive(Serialize)]
pub struct Lesson {
    content: serde_json::Value,
    // Same order as content.assets. No file URLs or absolute paths.
    audio: Vec<String>,
}

impl Lesson {
    pub(crate) fn title(&self) -> &str {
        self.content["title"].as_str().unwrap_or_default()
    }
}

// Only the file access contract is decoded here. The shared v1/v2 schema
// validates the complete document before it is used by the session.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Asset {
    path: String,
    kind: String,
    byte_length: u64,
    sha256: String,
}

fn read_file(
    dir: &Dir,
    path: &str,
    limit: u64,
    err: &'static str,
) -> Result<Vec<u8>, &'static str> {
    if path.split('/').any(|part| {
        part.is_empty() || part.ends_with(['.', ' ']) || part.contains(['\\', ':', '\0'])
    }) {
        return Err("path");
    }
    // cap-std also confines symlink resolution (including parent directories).
    let info = dir.metadata(path).map_err(|_| err)?;
    if !info.is_file() {
        return Err(err);
    }
    if info.len() > limit {
        return Err("size");
    }
    let file = dir.open(path).map_err(|_| err)?;
    if !file.metadata().map_err(|_| err)?.is_file() {
        return Err(err);
    }
    let mut bytes = Vec::new();
    file.take(limit + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| err)?;
    if bytes.len() as u64 > limit {
        return Err("size");
    }
    Ok(bytes)
}

pub(crate) fn load_lesson(root: &Path) -> Result<Lesson, &'static str> {
    let dir = Dir::open_ambient_dir(root, ambient_authority()).map_err(|_| MANIFEST)?;
    let bytes = read_file(&dir, "content.json", MANIFEST_LIMIT, MANIFEST)?;
    let content: serde_json::Value = serde_json::from_slice(&bytes).map_err(|_| MANIFEST)?;
    if content["format"] != "ankiniki-content"
        || !matches!(content["formatVersion"].as_u64(), Some(1 | 2))
    {
        return Err(MANIFEST);
    }
    let mut audio = Vec::new();
    let mut remaining = AUDIO_LIMIT;
    for entry in content["assets"].as_array().ok_or(MANIFEST)? {
        let asset = Asset::deserialize(entry).map_err(|_| MANIFEST)?;
        if asset.kind != "audio" || asset.byte_length == 0 {
            return Err(MANIFEST);
        }
        remaining = remaining.checked_sub(asset.byte_length).ok_or("limit")?;
        let clip = read_file(&dir, &asset.path, asset.byte_length, ASSET)?;
        if clip.len() as u64 != asset.byte_length {
            return Err("size");
        }
        if format!("{:x}", Sha256::digest(&clip)) != asset.sha256 {
            return Err("hash");
        }
        audio.push(STANDARD.encode(clip));
    }
    Ok(Lesson { content, audio })
}

#[tauri::command]
pub async fn open_lesson(app: AppHandle) -> Result<Option<Lesson>, &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        let Some(folder) = app
            .dialog()
            .file()
            .set_title("教材フォルダを選択")
            .blocking_pick_folder()
        else {
            return Ok(None);
        };
        let path = folder.into_path().map_err(|_| MANIFEST)?;
        crate::recent::load_and_remember(&app, &path).map(Some)
    })
    .await
    .map_err(|_| MANIFEST)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use std::fs;
    use tempfile::tempdir;

    fn example(name: &str) -> std::path::PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../../docs/examples/content")
            .join(name)
    }

    #[test]
    fn both_public_versions_return_only_declared_verified_audio() {
        for name in ["basic-practice", "markdown-practice"] {
            let root = example(name);
            let lesson = load_lesson(&root).unwrap();
            assert_eq!(
                lesson.audio,
                [STANDARD.encode(fs::read(root.join("audio/cue.wav")).unwrap())]
            );
        }
    }

    #[test]
    fn private_snapshot_checks_even_unused_assets_and_rejects_unsafe_paths() {
        let tmp = tempdir().unwrap();
        let root = tmp.path().join("lesson");
        fs::create_dir(&root).unwrap();
        let path = root.join("content.json");
        let mut content: Value = serde_json::from_slice(
            &fs::read(example("basic-practice").join("content.json")).unwrap(),
        )
        .unwrap();
        content["visibility"] = json!("private");
        content["items"].as_array_mut().unwrap().pop();
        content["assets"][0]["visibility"] = json!("private");
        let check = |doc: &Value| {
            fs::write(&path, doc.to_string()).unwrap();
            load_lesson(&root)
        };
        let bytes = fs::read(example("basic-practice").join("audio/cue.wav")).unwrap();
        fs::write(tmp.path().join("outside.wav"), &bytes).unwrap();
        for invalid in [
            "../outside.wav",
            "/outside.wav",
            "C:/outside.wav",
            r"..\outside.wav",
            "a:b",
        ] {
            content["assets"][0]["path"] = json!(invalid);
            assert_eq!(check(&content).err(), Some("path"));
        }
        content["assets"][0]["path"] = json!("clip.wav");
        let clip = root.join("clip.wav");
        assert_eq!(check(&content).err(), Some(ASSET));
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("../outside.wav", &clip).unwrap();
            assert_eq!(check(&content).err(), Some(ASSET));
            fs::remove_file(&clip).unwrap();
        }
        fs::write(&clip, b"short").unwrap();
        assert_eq!(check(&content).err(), Some("size"));
        fs::write(&clip, vec![0; bytes.len()]).unwrap();
        assert_eq!(check(&content).err(), Some("hash"));
        fs::write(&clip, bytes).unwrap();
        let lesson = check(&content).unwrap();
        fs::remove_file(&clip).unwrap();
        assert_eq!(lesson.audio.len(), 1);
        assert_eq!(lesson.content, content);
        content["assets"][0]["byteLength"] = json!(AUDIO_LIMIT + 1);
        assert_eq!(check(&content).err(), Some("limit"));
        content["formatVersion"] = json!(3);
        assert_eq!(check(&content).err(), Some(MANIFEST));
    }
}
