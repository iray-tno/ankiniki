//! Archive exports and imports through AnkiConnect, against mocked and stateful fakes.

#[path = "support/fake_anki.rs"]
mod fake_anki;

use std::fs;
use std::path::{Path, PathBuf};

use ankiniki_core::anki_connect::{
    apply_import, apply_update, collect_archive, plan_import_with, plan_update_with, AnkiClient,
    CollectOptions, FieldEdit, NoteEdit, TagsEdit, PLAN_ACTIONS,
};
use ankiniki_core::archive::{
    build_archive_files, read_archive_files, Archive, ArchiveFiles, Card,
};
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
            json!({ "action": "deckNamesAndIds" }),
            json!({ "Another": 2, "Default": 1 }),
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
                json!({ "sourceNoteId": note.note_id, "noteId": index + 1 })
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

fn options(deck: &str) -> CollectOptions {
    let manifest = fixture().manifest;
    CollectOptions {
        deck: deck.into(),
        query: None,
        created_at: manifest.created_at,
        generator: manifest.generator,
    }
}

/// An Anki holding the fixture.
async fn filled_anki() -> (ServerGuard, fake_anki::Shared) {
    let (server, anki) = fake_anki().await;
    let plan = show(&server.url()).await;
    assert_eq!(result(&server.url(), &plan).await.get("failure"), None);
    anki.lock().unwrap().writes.clear();
    (server, anki)
}

#[tokio::test]
async fn exports_the_same_bytes_as_the_archive_that_was_imported() {
    let (server, anki) = filled_anki().await;
    let client = AnkiClient::new(server.url());
    let mut input = collect_archive(&client, options("Programming"))
        .await
        .unwrap();
    assert!(anki.lock().unwrap().writes.is_empty());

    // Only the IDs differ; they count from 1 in the order the import added them.
    let archive = fixture();
    let note_ids: Vec<_> = archive.notes.iter().map(|note| note.note_id).collect();
    for note in &mut input.notes {
        note.note_id = note_ids[note.note_id as usize - 1];
    }
    for card in &mut input.cards {
        card.note_id = note_ids[card.note_id as usize - 1];
        card.card_id = archive
            .cards
            .iter()
            .find(|c| (c.note_id, c.ord) == (card.note_id, card.ord))
            .unwrap()
            .card_id;
    }
    for (path, bytes) in build_archive_files(&input).unwrap() {
        let expected = exchange().join("basic-archive/expected").join(&path);
        assert!(bytes == fs::read(expected).unwrap(), "{path} differs");
    }
}

#[tokio::test]
async fn refuses_to_export_incomplete_content() {
    let (server, anki) = filled_anki().await;
    let client = AnkiClient::new(server.url());
    let error = |deck: &'static str| {
        let client = &client;
        async move { collect_archive(client, options(deck)).await.unwrap_err() }
    };
    assert_eq!(error("Nowhere").await, "No cards match deck:\"Nowhere\"");

    let media = std::mem::take(&mut anki.lock().unwrap().media);
    let missing = error("Programming").await;
    assert!(missing.contains("Check Media"), "{missing}");
    assert!(
        missing.ends_with("\n- _code.css\n- cue.wav\n- diagram.svg"),
        "{missing}"
    );
    anki.lock().unwrap().media = media;

    let last = anki.lock().unwrap().notes.pop();
    let vanished = error("Programming").await;
    assert!(vanished.starts_with("Notes disappeared"), "{vanished}");
    assert!(vanished.ends_with("\n- 3"), "{vanished}");
    anki.lock().unwrap().notes.extend(last);

    anki.lock().unwrap().unsupported = Some("findModelsByName");
    let unsupported = error("Programming").await;
    assert!(
        unsupported.contains("cannot export an exchange archive"),
        "{unsupported}"
    );
    assert!(unsupported.ends_with("findModelsByName"), "{unsupported}");
}

#[tokio::test]
async fn edits_only_the_changed_parts_of_a_note() {
    let (server, anki) = fake_anki().await;
    anki.lock().unwrap().notes.push(json!({
        "modelName": "Basic",
        "deckName": "Default",
        "fields": { "Front": "<i>Q</i>\r\n", "Back": "A" },
        "tags": ["kept", "old"],
    }));
    let client = AnkiClient::new(server.url());

    let edit = NoteEdit {
        fields: vec![FieldEdit {
            name: "Back".into(),
            before: "A".into(),
            after: "<b>B</b>".into(),
        }],
        tags: None,
    };
    let stored = client.edit_note(1, &edit).await.unwrap();
    assert_eq!(stored.fields[0].value, "<i>Q</i>\r\n");
    assert_eq!(stored.fields[1].value, "<b>B</b>");
    assert_eq!(stored.tags, ["kept", "old"]);

    let retag = NoteEdit {
        fields: vec![],
        tags: Some(TagsEdit {
            before: vec!["old".into(), "kept".into()],
            after: vec!["kept".into(), "new".into()],
        }),
    };
    let stored = client.edit_note(1, &retag).await.unwrap();
    assert_eq!(stored.tags, ["kept", "new"]);
    assert_eq!(stored.fields[1].value, "<b>B</b>");
}

/// The fixture with a new back for the first note, a new extra for the second,
/// and a tag for each of them.
fn edited() -> Archive {
    let mut archive = fixture();
    archive.notes[0].fields.0["Back"] = "new back".into();
    archive.notes[1].fields.0["Back Extra"] = "new extra".into();
    for note in &mut archive.notes[..2] {
        note.tags.push("extra".into());
    }
    archive
}

#[tokio::test]
async fn updates_existing_notes_and_creates_the_missing_one() {
    let (server, anki) = filled_anki().await;
    let client = AnkiClient::new(server.url());
    let archive = edited();
    let cards = {
        let mut anki = anki.lock().unwrap();
        // Without the third note, it is created again.
        anki.notes.pop();
        anki.cards.pop();
        anki.notes[0]["tags"]
            .as_array_mut()
            .unwrap()
            .push(json!("mine"));
        anki.cards.clone()
    };

    let plan = plan_update_with(&client, &archive, false).await.unwrap();
    assert!(plan.can_apply);
    assert!(anki.lock().unwrap().writes.is_empty());
    let result = json!(apply_update(&client, &archive, &plan).await.unwrap());
    assert_eq!(result.get("failure"), None);
    assert_eq!(result["warnings"], json!([]));
    assert_eq!(
        result["notesUpdated"],
        json!([
            { "sourceNoteId": archive.notes[0].note_id, "noteId": 1 },
            { "sourceNoteId": archive.notes[1].note_id, "noteId": 2 },
        ])
    );
    assert_eq!(result["notesAdded"].as_array().unwrap().len(), 1);
    {
        let anki = anki.lock().unwrap();
        assert_eq!(anki.notes[0]["fields"]["Back"], "new back");
        assert_eq!(anki.notes[1]["fields"]["Back Extra"], "new extra");
        assert_eq!(
            anki.notes[0]["tags"],
            json!(["code", "日本語", "mine", "extra"])
        );
        // Existing cards stay in their decks.
        assert_eq!(anki.cards[..cards.len()], cards);
        assert_eq!(
            anki.writes.join(" "),
            "addNote updateNoteFields addTags updateNoteFields addTags"
        );
    }
    let again = plan_update_with(&client, &archive, false).await.unwrap();
    assert_eq!(again.unchanged.len(), 3);
}

#[tokio::test]
async fn stops_updating_at_a_note_that_cannot_be_written() {
    let (server, anki) = filled_anki().await;
    let client = AnkiClient::new(server.url());
    let archive = edited();
    let plan = plan_update_with(&client, &archive, false).await.unwrap();
    let item = format!("note {}", archive.notes[1].note_id);

    let typed = json!("typed meanwhile");
    anki.lock().unwrap().notes[1]["fields"]["Back Extra"] = typed.clone();
    let result = json!(apply_update(&client, &archive, &plan).await.unwrap());
    assert_eq!(result["notesUpdated"].as_array().unwrap().len(), 1);
    assert_eq!(
        result["failure"],
        json!({
            "step": "update",
            "item": item,
            "message": "changed in Anki after planning (Back Extra); nothing was written to it",
        })
    );
    assert_eq!(anki.lock().unwrap().notes[1]["fields"]["Back Extra"], typed);

    anki.lock().unwrap().keep_old_text = true;
    let plan = plan_update_with(&client, &archive, false).await.unwrap();
    let result = json!(apply_update(&client, &archive, &plan).await.unwrap());
    assert_eq!(result["notesUpdated"], json!([]));
    let message = result["failure"]["message"].as_str().unwrap();
    assert!(message.contains("did not store the new text of Back Extra"));

    // A failed creation leaves existing notes alone.
    anki.lock().unwrap().keep_old_text = false;
    let mut more = archive.clone();
    more.notes[2].fields.0["Question"] = "another".into();
    let plan = plan_update_with(&client, &more, false).await.unwrap();
    anki.lock().unwrap().refuse = Some(("addNote", 0));
    let result = json!(apply_update(&client, &more, &plan).await.unwrap());
    assert_eq!(result["failure"]["step"], "note");
    assert_eq!(result["notesUpdated"], json!([]));
    assert_eq!(anki.lock().unwrap().notes[1]["fields"]["Back Extra"], typed);
}

#[tokio::test]
async fn checks_actions_newer_edits_and_unicode_forms_before_updating() {
    let (server, anki) = filled_anki().await;
    let client = AnkiClient::new(server.url());
    let archive = edited();
    let plan = plan_update_with(&client, &archive, false).await.unwrap();
    anki.lock().unwrap().unsupported = Some("addTags");
    let error = apply_update(&client, &archive, &plan).await.unwrap_err();
    assert!(error.contains("cannot apply an archive update"), "{error}");
    anki.lock().unwrap().unsupported = Some("findNotes");
    let error = plan_update_with(&client, &archive, false)
        .await
        .unwrap_err();
    assert!(error.contains("cannot plan an archive update"), "{error}");
    anki.lock().unwrap().unsupported = None;
    assert!(anki.lock().unwrap().writes.is_empty());

    anki.lock().unwrap().notes[0]["mod"] = json!(4_000_000_000_i64);
    let blocked = plan_update_with(&client, &archive, false).await.unwrap();
    assert_eq!(
        json!(blocked.blocked),
        json!([{ "noteId": archive.notes[0].note_id, "reason": "newer-in-anki" }])
    );
    let forced = plan_update_with(&client, &archive, true).await.unwrap();
    assert_eq!(forced.updates.len(), 2);

    // Anki stores composed characters.
    let mut same = fixture();
    for (note, text) in [(0, "Front"), (2, "Source")] {
        same.notes[note].fields.0[text] = "か\u{3099}".into();
        anki.lock().unwrap().notes[note]["fields"][text] = json!("が");
    }
    let plan = plan_update_with(&client, &same, false).await.unwrap();
    assert_eq!(plan.unchanged.len(), 3);
}

#[tokio::test]
async fn escapes_note_type_names_when_looking_for_notes() {
    let (server, anki) = filled_anki().await;
    let client = AnkiClient::new(server.url());
    let name = "A_b*\"c: d";
    let mut archive = fixture();
    let old = std::mem::replace(&mut archive.models[1].name, name.into());
    archive.notes[1].model_name = name.into();
    {
        let mut anki = anki.lock().unwrap();
        for model in anki.models.iter_mut().filter(|m| m["name"] == old) {
            model["name"] = json!(name);
        }
        anki.notes[1]["modelName"] = json!(name);
    }
    // The fake rejects a search with an unescaped special character.
    let plan = plan_update_with(&client, &archive, false).await.unwrap();
    assert_eq!(plan.unchanged.len(), 3);
}
