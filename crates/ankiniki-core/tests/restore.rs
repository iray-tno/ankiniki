//! Restoring a package that Anki's own engine wrote.
#![cfg(all(feature = "anki-connect", feature = "sqlite"))]

#[path = "support/fake_anki.rs"]
mod fake_anki;

use ankiniki_core::anki_connect::{AnkiClient, RestorePlan};
use ankiniki_core::deck_package::PackageNote;
use fake_anki::fake_anki;
use serde_json::json;

#[tokio::test]
async fn sorts_notes_by_what_the_import_does_and_checks_the_result() {
    let (server, anki) = fake_anki().await;
    let client = AnkiClient::new(server.url());
    let note =
        |modified: i64| json!({ "modelName": "Basic", "fields": {}, "tags": [], "mod": modified });
    anki.lock().unwrap().notes = vec![note(9), note(10), note(11)];
    let notes = [1, 2, 3, 4, 5].map(|id| PackageNote { id, modified: 10 });
    let plan = client.plan_restore(&notes).await.unwrap();
    assert_eq!(
        plan,
        RestorePlan {
            missing: vec![4, 5],
            updated: vec![1],
            kept: vec![2, 3],
        }
    );

    anki.lock().unwrap().package = vec![note(10)];
    let missing = client.import_package("a.apkg", &plan.missing).await;
    assert_eq!(missing.unwrap(), [5]);
    client.import_file_in_anki("a.apkg").await.unwrap();
    assert_eq!(
        anki.lock().unwrap().writes,
        ["importPackage a.apkg", "guiImportFile a.apkg"]
    );
}
