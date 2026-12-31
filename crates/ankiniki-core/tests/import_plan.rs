//! Compares plans with the ones `planExchangeArchiveImport` and
//! `planExchangeArchiveUpdate` in `@ankiniki/shared` recorded for the same
//! scenarios.

use std::fs;
use std::path::{Path, PathBuf};

use ankiniki_core::archive::{read_archive_files, Archive, ArchiveFiles};
use ankiniki_core::import_plan::{notes_to_check, plan_import, ImportPlan, TargetState};
use ankiniki_core::update_plan::{plan_update, ExistingNote};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

const SCENARIOS: [&str; 4] = [
    "empty-collection",
    "already-present",
    "conflicts",
    "interop-edge-cases",
];

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/examples/exchange")
}

fn read_json(path: PathBuf) -> Value {
    serde_json::from_slice(&fs::read(path).unwrap()).unwrap()
}

fn archive(name: &str) -> Archive {
    let dir = root().join(name).join("expected");
    let manifest = read_json(dir.join("manifest.json"));
    let mut files = ArchiveFiles::new();
    let listed = manifest["files"].as_array().unwrap();
    for path in listed.iter().map(|file| file["path"].as_str().unwrap()) {
        files.insert(path.into(), fs::read(dir.join(path)).unwrap());
    }
    files.insert(
        "manifest.json".into(),
        fs::read(dir.join("manifest.json")).unwrap(),
    );
    read_archive_files(&files).unwrap()
}

fn scenario(name: &str) -> (Archive, TargetState, Vec<u64>) {
    let scenario = read_json(root().join("import-plans").join(format!("{name}.json")));
    let archive = archive(scenario["archive"].as_str().unwrap());
    let target = &scenario["target"];
    let media_sha256 = archive
        .media
        .iter()
        .map(|media| {
            let sha256 = target["media"][&media.name].as_str().map(|path| {
                let digest = Sha256::digest(fs::read(root().join(path)).unwrap());
                digest.iter().map(|b| format!("{b:02x}")).collect()
            });
            (media.name.clone(), sha256)
        })
        .collect();
    let state = TargetState {
        models: serde_json::from_value(target["models"].clone()).unwrap(),
        media_sha256,
        decks: serde_json::from_value(target["decks"].clone()).unwrap(),
        default_deck: "Default".into(),
    };
    let refused = serde_json::from_value(target["refusedNoteIds"].clone()).unwrap();
    (archive, state, refused)
}

fn plan(archive: &Archive, target: &TargetState, refused: &[u64]) -> ImportPlan {
    let addable: Vec<_> = notes_to_check(archive, target)
        .iter()
        .map(|note| !refused.contains(&note.note_id))
        .collect();
    plan_import(archive, target, &addable).unwrap()
}

#[test]
fn plans_the_same_as_typescript() {
    for name in SCENARIOS {
        let (archive, target, refused) = scenario(name);
        let notes = notes_to_check(&archive, &target);
        let plan = plan(&archive, &target, &refused);
        let expected = read_json(
            root()
                .join("import-plans/expected")
                .join(format!("{name}.json")),
        );
        assert_eq!(
            json!({ "canAddNotes": notes, "plan": plan }),
            expected,
            "{name}"
        );
    }
}

#[test]
fn plans_the_same_updates_as_typescript() {
    for name in [
        "updates",
        "blocked",
        "overwrite-newer",
        "conflicts",
        "interop-edge-cases",
    ] {
        let dir = root().join("update-plans");
        let update = read_json(dir.join(format!("{name}.json")));
        let (archive, target, refused) = scenario(update["importPlan"].as_str().unwrap());
        let base = plan(&archive, &target, &refused);
        let existing: Vec<ExistingNote> = serde_json::from_value(update["notes"].clone()).unwrap();
        let overwrite_newer = update["overwriteNewer"].as_bool().unwrap();
        let expected = read_json(dir.join("expected").join(format!("{name}.json")));
        assert_eq!(
            json!(plan_update(&archive, &base, &existing, overwrite_newer)),
            expected,
            "{name}"
        );
    }
}

#[test]
fn refuses_to_plan_from_an_incomplete_reading() {
    let (archive, mut target, _) = scenario("already-present");
    let name = archive.media[0].name.clone();
    target.media_sha256.shift_remove(&name);
    let error = plan_import(&archive, &target, &[true]).unwrap_err();
    assert_eq!(
        error.issues,
        [
            format!("media \"{name}\" was not looked up"),
            "3 notes needed a duplicate check, got 1 answers".into(),
        ]
    );
}
