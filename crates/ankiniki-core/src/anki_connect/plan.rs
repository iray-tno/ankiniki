use serde_json::json;
use sha2::{Digest, Sha256};

use super::collect::read_media;
use super::{AnkiClient, AnkiError, DEFAULT_TIMEOUT, READ_TIMEOUT};
use crate::archive::Archive;
use crate::import_plan::{notes_to_check, plan_import, ImportPlan, ModelDefinition, TargetState};

/// Matches `EXCHANGE_PLAN_ACTIONS` in `@ankiniki/shared`.
pub const PLAN_ACTIONS: [&str; 6] = [
    "deckNames",
    "deckNamesAndIds",
    "modelNames",
    "findModelsByName",
    "retrieveMediaFile",
    "canAddNotes",
];

/// Reads what [`plan_import`] needs from Anki and plans the import. Only read
/// actions are sent.
pub async fn plan_import_with(
    client: &AnkiClient,
    archive: &Archive,
) -> Result<ImportPlan, String> {
    let describe = |e: AnkiError| e.to_string();
    client
        .require_actions("plan an archive import", &PLAN_ACTIONS)
        .await?;

    let mut target = TargetState {
        decks: client.deck_names().await.map_err(describe)?,
        default_deck: client.default_deck_name().await.map_err(describe)?,
        ..TargetState::default()
    };
    let existing = client.model_names().await.map_err(describe)?;
    let shared: Vec<_> = archive
        .models
        .iter()
        .map(|model| &model.name)
        .filter(|name| existing.contains(name))
        .collect();
    if !shared.is_empty() {
        target.models = client
            .request::<Vec<ModelDefinition>>(
                "findModelsByName",
                json!({ "modelNames": shared }),
                DEFAULT_TIMEOUT,
            )
            .await
            .map_err(describe)?;
        // A listed model without a definition must not look like a new one.
        if let Some(name) = shared
            .iter()
            .find(|name| !target.models.iter().any(|m| m.name == ***name))
        {
            return Err(format!("Anki did not return the note type \"{name}\""));
        }
    }
    for media in &archive.media {
        let bytes = read_media(client, &media.name).await.map_err(describe)?;
        target.media_sha256.insert(
            media.name.clone(),
            bytes.map(|bytes| format!("{:x}", Sha256::digest(bytes))),
        );
    }
    let notes = notes_to_check(archive, &target);
    let addable: Vec<bool> = if notes.is_empty() {
        Vec::new()
    } else {
        client
            .request("canAddNotes", json!({ "notes": notes }), READ_TIMEOUT)
            .await
            .map_err(describe)?
    };
    plan_import(archive, &target, &addable).map_err(|e| e.to_string())
}
