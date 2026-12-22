//! Lessons opened on this device, newest first. Folder paths stay in Rust: the
//! renderer only sees an opaque id, the title and the folder's own name.
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};

use crate::{lesson, progress};

const ERROR: &str = "recent";
const FOLDER: &str = "folder";
const VERSION: u32 = 1;
const MAX_LESSONS: usize = 10;
static WRITER: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Entry {
    path: String,
    title: String,
}

#[derive(Serialize, Deserialize)]
struct Recent {
    version: u32,
    lessons: Vec<Entry>,
}

#[derive(Debug, PartialEq, Serialize)]
pub struct RecentLesson {
    id: String,
    title: String,
    folder: String,
}

fn id(entry: &Entry) -> String {
    progress::digest(entry.path.as_bytes())
}

/// The list is only a shortcut, so an unreadable one counts as empty.
fn read(file: &Path) -> Vec<Entry> {
    fs::read(file)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Recent>(&bytes).ok())
        .filter(|recent| recent.version == VERSION)
        .map(|recent| recent.lessons)
        .unwrap_or_default()
}

fn update(file: &Path, change: impl FnOnce(&mut Vec<Entry>)) -> Result<(), &'static str> {
    let _guard = WRITER.lock().map_err(|_| ERROR)?;
    let mut lessons = read(file);
    change(&mut lessons);
    let bytes = serde_json::to_vec(&Recent {
        version: VERSION,
        lessons,
    })
    .map_err(|_| ERROR)?;
    progress::write_atomic(file, &bytes).map_err(|_| ERROR)
}

fn remember(file: &Path, folder: &Path, title: &str) -> Result<(), &'static str> {
    // A path that is not Unicode cannot be stored exactly; leave it out.
    let path = folder.to_str().ok_or(ERROR)?.to_owned();
    let title = title.to_owned();
    update(file, |lessons| {
        lessons.retain(|entry| entry.path != path);
        lessons.insert(0, Entry { path, title });
        lessons.truncate(MAX_LESSONS);
    })
}

fn list(file: &Path) -> Vec<RecentLesson> {
    read(file)
        .iter()
        .map(|entry| RecentLesson {
            id: id(entry),
            title: entry.title.clone(),
            folder: Path::new(&entry.path)
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
        })
        .collect()
}

fn find(file: &Path, wanted: &str) -> Result<PathBuf, &'static str> {
    let entry = read(file).into_iter().find(|entry| id(entry) == wanted);
    let path = PathBuf::from(entry.ok_or(FOLDER)?.path);
    if path.is_dir() {
        Ok(path)
    } else {
        Err(FOLDER)
    }
}

fn list_file(app: &AppHandle) -> Result<PathBuf, &'static str> {
    Ok(app
        .path()
        .app_local_data_dir()
        .map_err(|_| ERROR)?
        .join("practice/recent.json"))
}

/// Loads a lesson and moves it to the top of the list. Failing to update the
/// list does not stop the lesson from opening.
pub(crate) fn load_and_remember(
    app: &AppHandle,
    folder: &Path,
) -> Result<lesson::Lesson, &'static str> {
    let lesson = lesson::load_lesson(folder)?;
    if let Ok(file) = list_file(app) {
        let _ = remember(&file, folder, lesson.title());
    }
    Ok(lesson)
}

#[tauri::command]
pub async fn list_recent_lessons(app: AppHandle) -> Result<Vec<RecentLesson>, &'static str> {
    let file = list_file(&app)?;
    tauri::async_runtime::spawn_blocking(move || list(&file))
        .await
        .map_err(|_| ERROR)
}

#[tauri::command]
pub async fn open_recent_lesson(
    app: AppHandle,
    id: String,
) -> Result<lesson::Lesson, &'static str> {
    tauri::async_runtime::spawn_blocking(move || {
        let folder = find(&list_file(&app)?, &id)?;
        load_and_remember(&app, &folder)
    })
    .await
    .map_err(|_| ERROR)?
}

#[tauri::command]
pub async fn forget_recent_lesson(app: AppHandle, id: String) -> Result<(), &'static str> {
    let file = list_file(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        update(&file, |lessons| {
            lessons.retain(|entry| self::id(entry) != id)
        })
    })
    .await
    .map_err(|_| ERROR)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    #[test]
    fn keeps_newest_first_without_duplicates_and_hides_paths() {
        let tmp = tempdir().unwrap();
        let file = tmp.path().join("practice/recent.json");
        assert!(list(&file).is_empty());
        let folders: Vec<_> = (0..=MAX_LESSONS)
            .map(|i| tmp.path().join(format!("lesson-{i}")))
            .collect();
        for (i, folder) in folders.iter().enumerate() {
            remember(&file, folder, &format!("Lesson {i}")).unwrap();
        }
        remember(&file, &folders[5], "Renamed").unwrap();
        let lessons = list(&file);
        assert_eq!(lessons.len(), MAX_LESSONS);
        assert_eq!(lessons[0].title, "Renamed");
        assert_eq!(lessons[0].folder, "lesson-5");
        assert_eq!(lessons[1].title, format!("Lesson {MAX_LESSONS}"));
        assert_eq!(lessons.iter().filter(|l| l.folder == "lesson-5").count(), 1);
        assert!(lessons.iter().all(|l| l.folder != "lesson-0"));
        let shown = serde_json::to_string(&lessons).unwrap();
        let parent = tmp.path().file_name().unwrap().to_str().unwrap();
        assert!(!shown.contains(parent));
    }

    #[test]
    fn opens_only_listed_existing_folders() {
        let tmp = tempdir().unwrap();
        let file = tmp.path().join("recent.json");
        let folder = tmp.path().join("lesson");
        remember(&file, &folder, "Lesson").unwrap();
        let known = list(&file).remove(0).id;
        assert_eq!(find(&file, &known), Err(FOLDER));
        fs::create_dir(&folder).unwrap();
        assert_eq!(find(&file, &known), Ok(folder.clone()));
        assert_eq!(find(&file, folder.to_str().unwrap()), Err(FOLDER));
        update(&file, |lessons| lessons.retain(|entry| id(entry) != known)).unwrap();
        assert!(list(&file).is_empty());
        assert_eq!(find(&file, &known), Err(FOLDER));
    }

    #[test]
    fn an_unreadable_list_is_empty_and_replaced() {
        let tmp = tempdir().unwrap();
        let file = tmp.path().join("recent.json");
        fs::write(&file, "corrupt").unwrap();
        assert!(list(&file).is_empty());
        remember(&file, &tmp.path().join("lesson"), "Lesson").unwrap();
        assert_eq!(list(&file).len(), 1);
    }
}
