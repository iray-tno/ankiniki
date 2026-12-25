use std::fs;
use std::path::{Path, PathBuf};

use ankiniki_core::archive::{
    build_archive_files, read_archive_files, ArchiveFiles, ArchiveInput, Card, MediaInput, Source,
};
use ankiniki_core::{field_media_references, model_media_references, ExchangeError};
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

const FIXTURES: [&str; 2] = ["basic-archive", "interop-edge-cases"];

fn fixture_dir(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../docs/examples/exchange")
        .join(name)
}

fn fixture_input(name: &str) -> ArchiveInput {
    fn part<T: DeserializeOwned>(input: &Value, key: &str) -> T {
        serde_json::from_value(input[key].clone()).unwrap()
    }
    let dir = fixture_dir(name);
    let input: Value = serde_json::from_slice(&fs::read(dir.join("input.json")).unwrap()).unwrap();
    ArchiveInput {
        created_at: part(&input, "createdAt"),
        generator: part(&input, "generator"),
        source: part(&input, "source"),
        models: part(&input, "models"),
        notes: part(&input, "notes"),
        cards: part(&input, "cards"),
        media: input["mediaFiles"]
            .as_object()
            .unwrap()
            .iter()
            .map(|(name, path)| MediaInput {
                name: name.clone(),
                bytes: fs::read(dir.join(path.as_str().unwrap())).unwrap(),
            })
            .collect(),
    }
}

/// Files written by `buildExchangeArchiveFiles` in `@ankiniki/shared`.
fn expected_files(name: &str) -> ArchiveFiles {
    let dir = fixture_dir(name).join("expected");
    let mut files = ArchiveFiles::new();
    for prefix in ["", "media/"] {
        // Archives without media have no folder for it.
        for entry in fs::read_dir(dir.join(prefix)).into_iter().flatten() {
            let entry = entry.unwrap();
            if entry.file_type().unwrap().is_file() {
                files.insert(
                    format!("{prefix}{}", entry.file_name().to_str().unwrap()),
                    fs::read(entry.path()).unwrap(),
                );
            }
        }
    }
    files
}

fn edit_json(files: &mut ArchiveFiles, path: &str, edit: impl FnOnce(&mut Value)) {
    let mut value = serde_json::from_slice(&files[path]).unwrap();
    edit(&mut value);
    files.insert(path.into(), value.to_string().into_bytes());
}

fn assert_issues(error: ExchangeError, expected: &[&str]) {
    for text in expected {
        assert!(
            error.issues.iter().any(|issue| issue.contains(text)),
            "missing {text:?} in {error}"
        );
    }
}

#[test]
fn builds_the_same_bytes_as_typescript() {
    for name in FIXTURES {
        let files = build_archive_files(&fixture_input(name)).unwrap();
        let expected = expected_files(name);
        for (path, bytes) in &files {
            assert_eq!(
                String::from_utf8_lossy(bytes),
                String::from_utf8_lossy(&expected[path]),
                "{name}/{path}"
            );
        }
        // Map equality compares paths and exact bytes, ignoring order.
        assert_eq!(files, expected, "{name}");
        assert_eq!(files.keys().next().unwrap(), "manifest.json");
    }
}

#[test]
fn reads_archives_written_by_typescript() {
    for name in FIXTURES {
        let mut input = fixture_input(name);
        let archive = read_archive_files(&expected_files(name)).unwrap();
        input.notes.sort_by_key(|note| note.note_id);
        input.cards.sort_by_key(|card| card.card_id);
        assert_eq!(archive.notes, input.notes);
        assert_eq!(archive.cards, input.cards);
        assert_eq!(archive.models.len(), input.models.len());
        for model in &input.models {
            assert!(archive.models.contains(model), "{}", model.name);
        }
        assert_eq!(archive.media.len(), input.media.len());
        for media in &input.media {
            let entry = archive.media.iter().find(|m| m.name == media.name).unwrap();
            assert_eq!(archive.media_bytes[&entry.path], media.bytes);
        }
        assert_eq!(archive.manifest.source, input.source);
        assert!(!archive.manifest.guarantees.scheduling);
    }
}

#[test]
fn finds_media_references() {
    assert_eq!(
        field_media_references(concat!(
            r#"[sound:a b.mp3] <img alt="x" src="pic%20one.png"> "#,
            "<img src='q&amp;a.jpg'> <audio src=clip.ogg> ",
            r#"<img src="https://example.com/x.png"> <img src="data:image/png;base64,AA">"#
        )),
        ["a b.mp3", "clip.ogg", "pic one.png", "q&a.jpg"]
    );
    let model = serde_json::from_value(json!({
        "name": "M",
        "kind": "standard",
        "fields": ["F"],
        "templates": [{
            "name": "Card 1",
            "front": "<script src=\"_helper.js\"></script>{{F}}",
            "back": "<img src=\"_logo.png\">"
        }],
        "css": "@import url(\"_base.css\"); .card { background: url(_bg.jpg); }"
    }))
    .unwrap();
    assert_eq!(
        model_media_references(&model),
        ["_base.css", "_bg.jpg", "_helper.js", "_logo.png"]
    );
}

#[test]
fn lists_every_inconsistency_instead_of_building() {
    let mut input = fixture_input("basic-archive");
    input.media.retain(|media| media.name != "cue.wav");
    input.media.push(MediaInput {
        name: "unused.txt".into(),
        bytes: vec![1],
    });
    input.notes[0].fields = [("Front", "only front"), ("Side", "")]
        .into_iter()
        .collect();
    input.notes[1].model_name = "Missing".into();
    input.cards.retain(|card| card.note_id != 1700000000003);
    for (card_id, note_id) in [(1, 1700000000001), (2, 99), (2, 99)] {
        input.cards.push(Card {
            card_id,
            note_id,
            ord: 5,
            deck_name: "X".into(),
        });
    }
    assert_issues(
        build_archive_files(&input).unwrap_err(),
        &[
            "Card 2 appears more than once",
            "missing: Back; extra: Side",
            "Card 1 uses template 5, but model \"Basic (and reversed card)\" has 2",
            "Card 2 refers to missing note 99",
            "Note 1700000000003 has no cards",
            "Note 1700000000002 uses undefined model \"Missing\"",
            "Model \"Cloze\" is not used",
            "\"cue.wav\" is not included",
            "\"unused.txt\" is not referenced",
        ],
    );
}

#[test]
fn validates_typed_input_like_an_archive() {
    let mut input = fixture_input("basic-archive");
    input.media[0].name = "../escape.css".into();
    input.notes[0].note_id = 0;
    input.notes[1].tags = vec![String::new()];
    input.models[0].fields = vec!["Front".into(), "Front".into()];
    input.models[1].templates.clear();
    input.cards[0].deck_name.clear();
    let error = build_archive_files(&input).unwrap_err();
    assert_eq!(error.issues.len(), 6, "{error}");
    assert_issues(
        error,
        &[
            "one path segment",
            "0.noteId",
            "1.tags.0",
            "0.fields: Field names must be unique",
            "1.templates: Must not be empty",
            "0.deckName",
        ],
    );

    for created_at in [
        "2026-12-23",
        "2026-12-23T09:00:00+09:00",
        "2026-12-23T09:00:00.1Z",
    ] {
        let mut input = fixture_input("basic-archive");
        input.created_at = created_at.into();
        assert_issues(build_archive_files(&input).unwrap_err(), &["createdAt"]);
    }
}

#[test]
fn checks_format_and_version_before_anything_else() {
    for (key, value, message) in [
        ("format", json!("other"), "Not an ankiniki-exchange archive"),
        (
            "formatVersion",
            json!(2),
            "Unsupported ankiniki-exchange version 2",
        ),
    ] {
        let mut files = expected_files("basic-archive");
        files.shift_remove("notes.json");
        edit_json(&mut files, "manifest.json", |manifest| {
            manifest[key] = value;
            manifest["unknown"] = json!(true);
        });
        let error = read_archive_files(&files).unwrap_err();
        assert!(error.message.starts_with(message), "{error}");
    }
}

#[test]
fn rejects_unknown_manifest_keys_and_changed_guarantees() {
    let mut files = expected_files("basic-archive");
    edit_json(&mut files, "manifest.json", |manifest| {
        manifest["scheduling"] = json!([]);
        manifest["guarantees"]["scheduling"] = json!(true);
        manifest["source"]["kind"] = json!("file");
    });
    assert_issues(
        read_archive_files(&files).unwrap_err(),
        &[
            "Unrecognized key \"scheduling\"",
            "guarantees.scheduling",
            "source.kind",
        ],
    );
}

#[test]
fn detects_modified_missing_and_unlisted_files() {
    let mut files = expected_files("basic-archive");
    let same_size = files["cards.json"].len();
    files.insert("cards.json".into(), vec![b' '; same_size]);
    files.insert("notes.json".into(), b"[]".to_vec());
    let media = files.keys().find(|path| path.starts_with("media/"));
    let media = media.unwrap().clone();
    files.shift_remove(&media);
    files.insert("extra.txt".into(), vec![1]);
    assert_issues(
        read_archive_files(&files).unwrap_err(),
        &[
            "cards.json does not match its SHA-256",
            "notes.json is 2 bytes",
            "is listed but missing",
            "extra.txt is not listed",
        ],
    );
}

#[test]
fn rejects_wrong_counts_and_requires_a_readable_manifest() {
    let mut files = expected_files("basic-archive");
    edit_json(&mut files, "manifest.json", |manifest| {
        manifest["counts"]["cards"] = json!(4);
    });
    assert_issues(
        read_archive_files(&files).unwrap_err(),
        &["manifest counts 4 cards, archive has 5"],
    );

    files.insert("manifest.json".into(), b"\xFF".to_vec());
    let error = read_archive_files(&files).unwrap_err();
    assert!(error.message.contains("not valid UTF-8 JSON"), "{error}");
    files.shift_remove("manifest.json");
    let error = read_archive_files(&files).unwrap_err();
    assert_eq!(error.message, "Archive is missing manifest.json");
}

#[test]
fn a_lesson_keeps_where_it_came_from() {
    let expected = expected_files("lesson-archive");
    let archive = read_archive_files(&expected).unwrap();
    assert_eq!(
        archive.manifest.source,
        Source::Lesson {
            package_id: "ankiniki.example.speaking".into(),
            revision: 1,
            decks: vec!["English::Speaking".into()],
        }
    );
    let input = ArchiveInput {
        created_at: archive.manifest.created_at,
        generator: archive.manifest.generator,
        source: archive.manifest.source,
        models: archive.models,
        notes: archive.notes,
        cards: archive.cards,
        media: vec![],
    };
    assert_eq!(build_archive_files(&input).unwrap(), expected);

    let mut mixed = expected;
    edit_json(&mut mixed, "manifest.json", |manifest| {
        manifest["source"]["ankiConnectVersion"] = json!(6);
    });
    assert_issues(
        read_archive_files(&mixed).unwrap_err(),
        &["ankiConnectVersion"],
    );
}
