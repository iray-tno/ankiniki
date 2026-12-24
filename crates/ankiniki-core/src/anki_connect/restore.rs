//! Restores deck packages. Same rules as `anki-restore.ts` in
//! `@ankiniki/shared`: AnkiConnect imports with scheduling, and replaces the
//! text of a note only if the package has a newer edit. It takes no options.

use std::collections::HashMap;

use serde::Serialize;
use serde_json::{json, Value};

use super::backup::PACKAGE_TIMEOUT;
use super::update::NOTES_PER_REQUEST;
use super::{AnkiClient, AnkiError, DEFAULT_TIMEOUT};
use crate::deck_package::PackageNote;

/// What importing a package does with its notes. This compares note IDs, Anki
/// compares GUIDs; the two agree for a package made from the same collection.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct RestorePlan {
    /// Not in Anki: these come back with their scheduling and history.
    pub missing: Vec<i64>,
    /// In Anki with an older edit: their text is replaced, nothing else.
    pub updated: Vec<i64>,
    /// In Anki and not older: these stay entirely as they are.
    pub kept: Vec<i64>,
}

impl AnkiClient {
    /// The notes that exist, with their last edit if AnkiConnect tells it.
    async fn edits(&self, ids: &[i64]) -> Result<HashMap<i64, Option<i64>>, AnkiError> {
        let mut found = HashMap::new();
        for ids in ids.chunks(NOTES_PER_REQUEST) {
            let notes = self.existing_notes(ids).await?;
            found.extend(notes.into_iter().map(|note| (note.note_id, note.modified)));
        }
        Ok(found)
    }

    pub async fn plan_restore(&self, notes: &[PackageNote]) -> Result<RestorePlan, AnkiError> {
        let ids: Vec<_> = notes.iter().map(|note| note.id).collect();
        let found = self.edits(&ids).await?;
        let mut plan = RestorePlan::default();
        for note in notes {
            match found.get(&note.id) {
                None => plan.missing.push(note.id),
                Some(Some(modified)) if note.modified > *modified => plan.updated.push(note.id),
                Some(_) => plan.kept.push(note.id),
            }
        }
        Ok(plan)
    }

    /// Has Anki import the package at `path`, a path on the computer Anki runs
    /// on. Returns the notes of `missing` that are still not there.
    pub async fn import_package(&self, path: &str, missing: &[i64]) -> Result<Vec<i64>, AnkiError> {
        let imported: bool = self
            .request("importPackage", json!({ "path": path }), PACKAGE_TIMEOUT)
            .await?;
        if !imported {
            return Err(AnkiError::Validation(
                "Anki could not import the package".into(),
            ));
        }
        let found = self.edits(missing).await?;
        let mut missing = missing.to_vec();
        missing.retain(|id| !found.contains_key(id));
        Ok(missing)
    }

    /// Opens Anki's import dialog; the user decides there.
    pub async fn import_file_in_anki(&self, path: &str) -> Result<(), AnkiError> {
        self.request::<Value>("guiImportFile", json!({ "path": path }), DEFAULT_TIMEOUT)
            .await?;
        Ok(())
    }
}
