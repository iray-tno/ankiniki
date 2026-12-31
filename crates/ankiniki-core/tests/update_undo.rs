//! Undoing an update, against the same fixture as `@ankiniki/shared`.
#![cfg(feature = "anki-connect")]

#[path = "support/fake_anki.rs"]
mod fake_anki;

use ankiniki_core::anki_connect::{apply_undo, plan_undo_with, AnkiClient};
use ankiniki_core::update_plan::{ExistingNote, FieldChange, MatchedBy, NoteUpdate};
use ankiniki_core::update_undo::{plan_undo, UpdateRecord};
use fake_anki::fake_anki;
use serde_json::{json, Value};

const FIXTURE: &str = include_str!("../../../docs/examples/exchange/update-records/undo.json");

#[test]
fn plans_the_shared_fixture() {
    let fixture: Value = serde_json::from_str(FIXTURE).unwrap();
    let record = UpdateRecord::parse(fixture["record"].to_string().as_bytes()).unwrap();
    assert_eq!(serde_json::to_value(&record).unwrap(), fixture["record"]);
    let notes = fixture["anki"].as_array().unwrap().iter();
    let notes: Vec<ExistingNote> = notes
        .filter(|note| note.get("noteId").is_some())
        .map(|note| serde_json::from_value(note.clone()).unwrap())
        .collect();
    let plan = plan_undo(&record.notes, &notes);
    assert_eq!(serde_json::to_value(plan).unwrap(), fixture["plan"]);

    let mut other = fixture["record"].clone();
    other["version"] = json!(3);
    assert!(UpdateRecord::parse(other.to_string().as_bytes()).is_err());
}

#[tokio::test]
async fn puts_back_the_text_and_only_the_added_tags() {
    let (server, anki) = fake_anki().await;
    let client = AnkiClient::new(server.url());
    let note = |back: &str, tags: Value| json!({ "modelName": "Basic", "fields": { "Front": "f", "Back": back }, "tags": tags });
    let updated = note("new", json!(["code::js", "mine", "Code"]));
    anki.lock().unwrap().notes = vec![updated.clone()];
    let update = NoteUpdate {
        note_id: 9,
        target_note_id: 1,
        matched_by: MatchedBy::Id,
        fields: vec![FieldChange {
            name: "Back".into(),
            before: "old".into(),
            after: "new".into(),
        }],
        tags_to_add: vec!["code".into()],
    };
    let record = UpdateRecord::new(&[update], "a.zip".into(), "2026-12-25T00:00:00Z".into());
    let plan = plan_undo_with(&client, &record).await.unwrap();

    // Changed after planning.
    anki.lock().unwrap().notes[0]["tags"] = json!(["later"]);
    let result = apply_undo(&client, &record, &plan).await.unwrap();
    assert_eq!(result.undone, [] as [i64; 0]);
    let message = result.failure.unwrap().message;
    assert!(
        message.contains("changed in Anki after planning"),
        "{message}"
    );

    anki.lock().unwrap().notes = vec![updated.clone()];
    anki.lock().unwrap().keep_old_text = true;
    let result = apply_undo(&client, &record, &plan).await.unwrap();
    let message = result.failure.unwrap().message;
    assert!(message.contains("did not store the old text"), "{message}");

    anki.lock().unwrap().keep_old_text = false;
    anki.lock().unwrap().notes = vec![updated];
    let result = apply_undo(&client, &record, &plan).await.unwrap();
    assert_eq!((result.undone, result.failure), (vec![1], None));
    assert_eq!(
        anki.lock().unwrap().notes,
        [note("old", json!(["code::js", "mine"]))]
    );
    let plan = plan_undo_with(&client, &record).await.unwrap();
    assert!(plan.nothing_to_undo());

    // Only a removed tag to put back.
    let mut removed = record.clone();
    removed.notes[0].tags_removed = vec!["Gone".into(), "MINE".into()];
    let plan = plan_undo_with(&client, &removed).await.unwrap();
    let result = apply_undo(&client, &removed, &plan).await.unwrap();
    assert_eq!((result.undone, result.failure), (vec![1], None));
    assert_eq!(
        anki.lock().unwrap().notes,
        [note("old", json!(["code::js", "mine", "Gone"]))]
    );

    anki.lock().unwrap().unsupported = Some("updateNote");
    assert!(apply_undo(&client, &record, &plan).await.is_err());
}
