//! Archive imports through AnkiConnect, against mocked and stateful fakes.

#[path = "support/fake_anki.rs"]
mod fake_anki;

use std::fs;
use std::path::{Path, PathBuf};

use ankiniki_core::anki_connect::{apply_import, plan_import_with, AnkiClient, PLAN_ACTIONS};
use ankiniki_core::archive::{read_archive_files, Archive, ArchiveFiles, Card};
use ankiniki_core::import_plan::ImportPlan;
use base64::{engine::general_purpose::STANDARD, Engine};
use fake_anki::{fake_anki, FakeAnki};
use mockito::{Matcher, Mock, Server, ServerGuard};
use serde_json::{json, Value};

fn exchange() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../docs/examples/exchange")
}

fn json_file(path: &str) -> Value {
    serde_json::from_slice(&fs::read(exchange().join(path)).unwrap()).unwrap()
}

fn fixture() -> Archive {
    let dir = exchange().join("basic-archive/expected");
    let manifest = json_file("basic-archive/expected/manifest.json");
    let mut files = ArchiveFiles::new();
    for path in manifest["files"]
        .as_array()
        .unwrap()
        .iter()
        .map(|file| file["path"].as_str().unwrap())
        .chain(["manifest.json"])
    {
        files.insert(path.into(), fs::read(dir.join(path)).unwrap());
    }
    read_archive_files(&files).unwrap()
}

async fn show(url: &str) -> ImportPlan {
    plan_import_with(&AnkiClient::new(url), &fixture())
        .await
        .unwrap()
}

async fn result(url: &str, plan: &ImportPlan) -> Value {
    let result = apply_import(&AnkiClient::new(url), &fixture(), plan).await;
    serde_json::to_value(result).unwrap()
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

    let plan = plan_import_with(&AnkiClient::new(server.url()), &fixture())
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
    let error = plan_import_with(&AnkiClient::new(server.url()), &fixture())
        .await
        .unwrap_err();
    assert!(
        error.ends_with("findModelsByName, retrieveMediaFile, canAddNotes"),
        "{error}"
    );
    reflect.assert_async().await;
}

#[tokio::test]
async fn imports_everything_into_an_empty_anki() {
    let (server, anki) = fake_anki().await;
    let shown = show(&server.url()).await;
    assert!(anki.lock().unwrap().writes.is_empty());
    let result = result(&server.url(), &shown).await;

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
    let again = show(&server.url()).await;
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
    let shown = show(&server.url()).await;
    anki.lock().unwrap().refuse = Some(("addNote", 1));
    let result = result(&server.url(), &shown).await;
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
    let shown = show(&server.url()).await;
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
    let applied = apply_import(&client, &archive, &shown).await;
    assert_eq!(
        serde_json::to_value(applied).unwrap()["warnings"],
        json!([format!(
            "note {cloze}: Anki generated card ordinals [0, 1], archive has [0, 1, 2]"
        )])
    );

    *anki.lock().unwrap() = FakeAnki::default();
    let name = "diagram.svg";
    anki.lock().unwrap().media.insert(name.into(), "".into());
    let applied = serde_json::to_value(apply_import(&client, &archive, &shown).await).unwrap();
    assert_eq!(applied["failure"]["item"], name);
    let message = applied["failure"]["message"].as_str().unwrap();
    assert!(message.contains("diagram.svg-1"), "{message}");
    assert_eq!(applied["notesAdded"], json!([]));
    assert_eq!(anki.lock().unwrap().media[name], "");
}
