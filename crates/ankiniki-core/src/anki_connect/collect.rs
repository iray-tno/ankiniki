use std::collections::{BTreeSet, HashSet};

use base64::{engine::general_purpose::STANDARD, Engine};
use indexmap::IndexMap;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{AnkiClient, AnkiError, DEFAULT_TIMEOUT, READ_TIMEOUT};
use crate::archive::{
    ArchiveInput, Card, Generator, MediaInput, Model, ModelKind, Note, Source, SourceKind, Template,
};
use crate::import_plan::ModelDefinition;
use crate::{archive_media_references, ExchangeError};

/// Matches `EXCHANGE_EXPORT_ACTIONS` in `@ankiniki/shared`.
pub const EXPORT_ACTIONS: [&str; 5] = [
    "findCards",
    "cardsInfo",
    "notesInfo",
    "findModelsByName",
    "retrieveMediaFile",
];

#[derive(Debug, Clone)]
pub struct CollectOptions {
    pub deck: String,
    /// Extra Anki search terms, combined with the deck.
    pub query: Option<String>,
    /// UTC timestamp such as `2026-12-23T09:00:00.000Z`.
    pub created_at: String,
    pub generator: Generator,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CardInfo {
    card_id: u64,
    note: u64,
    ord: u64,
    deck_name: String,
}

#[derive(Deserialize)]
struct FieldInfo {
    value: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoteInfo {
    note_id: u64,
    model_name: String,
    tags: Vec<String>,
    fields: IndexMap<String, FieldInfo>,
    cards: Vec<u64>,
}

fn to_model(mut definition: ModelDefinition) -> Model {
    definition.flds.sort_by_key(|field| field.ord);
    definition.tmpls.sort_by_key(|template| template.ord);
    Model {
        name: definition.name,
        kind: if definition.kind == 1 {
            ModelKind::Cloze
        } else {
            ModelKind::Standard
        },
        fields: definition.flds.into_iter().map(|f| f.name).collect(),
        templates: definition
            .tmpls
            .into_iter()
            .map(|t| Template {
                name: t.name,
                front: t.qfmt,
                back: t.afmt,
            })
            .collect(),
        css: definition.css,
    }
}

async fn cards_info(client: &AnkiClient, ids: &[u64]) -> Result<Vec<CardInfo>, AnkiError> {
    client
        .request("cardsInfo", json!({ "cards": ids }), READ_TIMEOUT)
        .await
}

/// Reads everything an archive needs from AnkiConnect, as
/// `collectExchangeArchiveInput` in `@ankiniki/shared` does. The unit is the
/// note: notes are selected from the deck's cards, and every card of a selected
/// note is included with its own deck. Only read actions are sent.
///
/// The reads are separate requests, so edits made in Anki meanwhile can make
/// them disagree; the archive states `consistentSnapshot: false`.
pub async fn collect_archive(
    client: &AnkiClient,
    options: CollectOptions,
) -> Result<ArchiveInput, String> {
    let describe = |e: AnkiError| e.to_string();
    let anki_connect_version = client.version().await.map_err(describe)?;
    client
        .require_actions("export an exchange archive", &EXPORT_ACTIONS)
        .await?;

    let mut search = format!("deck:\"{}\"", options.deck.replace('"', "\\\""));
    if let Some(query) = &options.query {
        search = format!("{search} {query}");
    }
    let found: Vec<u64> = client
        .request("findCards", json!({ "query": search }), READ_TIMEOUT)
        .await
        .map_err(describe)?;
    let mut cards = cards_info(client, &found).await.map_err(describe)?;
    if cards.is_empty() {
        return Err(format!("No cards match {search}"));
    }

    let note_ids: BTreeSet<u64> = cards.iter().map(|card| card.note).collect();
    // A note deleted meanwhile is answered as `{}`.
    let answers: Vec<Value> = client
        .request("notesInfo", json!({ "notes": note_ids }), READ_TIMEOUT)
        .await
        .map_err(describe)?;
    let notes: Vec<NoteInfo> = answers
        .into_iter()
        .filter(|answer| answer.get("noteId").is_some())
        .map(serde_json::from_value)
        .collect::<Result<_, _>>()
        .map_err(|e| describe(AnkiError::InvalidResponse(e.to_string())))?;
    let vanished: Vec<_> = note_ids
        .iter()
        .filter(|id| !notes.iter().any(|note| note.note_id == **id))
        .map(u64::to_string)
        .collect();
    if !vanished.is_empty() {
        return Err(ExchangeError::new(
            "Notes disappeared during export; try again when Anki is idle:",
            vanished,
        )
        .to_string());
    }

    let known: HashSet<u64> = cards.iter().map(|card| card.card_id).collect();
    let others: Vec<u64> = notes
        .iter()
        .flat_map(|note| note.cards.iter().copied())
        .filter(|id| !known.contains(id))
        .collect();
    if !others.is_empty() {
        cards.extend(cards_info(client, &others).await.map_err(describe)?);
    }

    let model_names: BTreeSet<&String> = notes.iter().map(|note| &note.model_name).collect();
    let definitions: Vec<ModelDefinition> = client
        .request(
            "findModelsByName",
            json!({ "modelNames": model_names }),
            DEFAULT_TIMEOUT,
        )
        .await
        .map_err(describe)?;
    let models: Vec<Model> = definitions.into_iter().map(to_model).collect();
    let notes: Vec<Note> = notes
        .into_iter()
        .map(|note| Note {
            note_id: note.note_id,
            model_name: note.model_name,
            tags: note.tags,
            fields: note
                .fields
                .into_iter()
                .map(|(name, field)| (name, field.value))
                .collect(),
        })
        .collect();

    let mut media = Vec::new();
    let mut missing = Vec::new();
    for name in archive_media_references(&models, &notes) {
        match read_media(client, &name).await.map_err(describe)? {
            Some(bytes) => media.push(MediaInput { name, bytes }),
            None => missing.push(name),
        }
    }
    if !missing.is_empty() {
        return Err(ExchangeError::new(
            "Referenced media files are missing from the Anki collection (Tools > Check Media):",
            missing,
        )
        .to_string());
    }

    Ok(ArchiveInput {
        created_at: options.created_at,
        generator: options.generator,
        source: Source {
            kind: SourceKind::AnkiConnect,
            anki_connect_version: anki_connect_version.into(),
            decks: vec![options.deck],
            query: options.query,
        },
        models,
        notes,
        cards: cards
            .into_iter()
            .map(|card| Card {
                card_id: card.card_id,
                note_id: card.note,
                ord: card.ord,
                deck_name: card.deck_name,
            })
            .collect(),
        media,
    })
}

/// A media file's contents, or `None` when Anki has no such file.
pub(super) async fn read_media(
    client: &AnkiClient,
    name: &str,
) -> Result<Option<Vec<u8>>, AnkiError> {
    let answer = client
        .request(
            "retrieveMediaFile",
            json!({ "filename": name }),
            READ_TIMEOUT,
        )
        .await?;
    decode_media(name, answer)
}

/// `retrieveMediaFile` answers base64 text, or `false` for a missing file.
fn decode_media(name: &str, answer: Value) -> Result<Option<Vec<u8>>, AnkiError> {
    let invalid = || AnkiError::InvalidResponse(format!("media \"{name}\" is not base64 text"));
    match answer {
        Value::Bool(false) => Ok(None),
        Value::String(text) => STANDARD.decode(text).map(Some).map_err(|_| invalid()),
        _ => Err(invalid()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_missing_media_from_unreadable_answers() {
        assert_eq!(decode_media("a", json!(false)), Ok(None));
        assert_eq!(decode_media("a", json!("")), Ok(Some(Vec::new())));
        for answer in [json!(null), json!(true), json!("%")] {
            assert!(decode_media("a", answer).is_err());
        }
    }
}
