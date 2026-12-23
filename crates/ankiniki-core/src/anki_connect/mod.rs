//! AnkiConnect client, and exporting and importing exchange archives with it.
//! Needs the `anki-connect` feature.

mod apply;
mod collect;
mod plan;

pub use apply::{apply_import, AddedNote, Failure, ImportResult, Step, APPLY_ACTIONS};
pub use collect::{collect_archive, CollectOptions, EXPORT_ACTIONS};
pub use plan::{plan_import_with, PLAN_ACTIONS};

use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::fmt;
use std::time::Duration;

/// AnkiConnect API version sent with every request (matches `@ankiniki/shared`).
pub const API_VERSION: u32 = 6;
/// Default timeout for ordinary requests (matches `ANKI_CONNECT.DEFAULT_TIMEOUT`).
pub const DEFAULT_TIMEOUT: Duration = Duration::from_secs(5);
/// AnkiWeb sync can take much longer than a local query.
pub const SYNC_TIMEOUT: Duration = Duration::from_secs(120);
/// Media files and duplicate checks for many notes take longer than queries.
pub(crate) const READ_TIMEOUT: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum AnkiError {
    /// Anki is not running or AnkiConnect is not listening at the URL.
    Unreachable(String),
    /// The request did not complete within the timeout.
    Timeout,
    /// AnkiConnect answered with an `error` value.
    Anki(String),
    /// The response could not be understood.
    InvalidResponse(String),
    /// The request was rejected before contacting Anki.
    Validation(String),
}

impl fmt::Display for AnkiError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            AnkiError::Unreachable(url) => write!(
                f,
                "Cannot connect to AnkiConnect at {url}. Make sure Anki is running with the AnkiConnect add-on."
            ),
            AnkiError::Timeout => write!(f, "AnkiConnect request timed out"),
            AnkiError::Anki(msg) => write!(f, "AnkiConnect error: {msg}"),
            AnkiError::InvalidResponse(msg) => {
                write!(f, "Unexpected AnkiConnect response: {msg}")
            }
            AnkiError::Validation(msg) => write!(f, "{msg}"),
        }
    }
}

impl std::error::Error for AnkiError {}

#[derive(Deserialize)]
struct Envelope {
    #[serde(default)]
    result: Value,
    #[serde(default)]
    error: Option<String>,
}

#[derive(Deserialize)]
struct Reflection {
    actions: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DueCards {
    /// Raw `cardsInfo` entries, passed through unchanged.
    pub cards: Vec<Value>,
    /// Number of due cards before applying the limit.
    pub total: usize,
}

pub struct AnkiClient {
    url: String,
    http: reqwest::Client,
}

impl AnkiClient {
    pub fn new(url: impl Into<String>) -> Self {
        Self {
            url: url.into(),
            http: reqwest::Client::new(),
        }
    }

    pub async fn request<T: DeserializeOwned>(
        &self,
        action: &str,
        params: Value,
        timeout: Duration,
    ) -> Result<T, AnkiError> {
        let body = json!({ "action": action, "version": API_VERSION, "params": params });
        let response = self
            .http
            .post(&self.url)
            .json(&body)
            .timeout(timeout)
            .send()
            .await
            .map_err(|e| self.map_transport_error(e))?;

        let envelope: Envelope = response
            .json()
            .await
            .map_err(|e| AnkiError::InvalidResponse(e.to_string()))?;

        if let Some(error) = envelope.error {
            return Err(AnkiError::Anki(error));
        }
        serde_json::from_value(envelope.result)
            .map_err(|e| AnkiError::InvalidResponse(e.to_string()))
    }

    fn map_transport_error(&self, error: reqwest::Error) -> AnkiError {
        if error.is_timeout() {
            AnkiError::Timeout
        } else if error.is_connect() {
            AnkiError::Unreachable(self.url.clone())
        } else {
            AnkiError::InvalidResponse(error.to_string())
        }
    }

    pub async fn version(&self) -> Result<u32, AnkiError> {
        self.request("version", json!({}), DEFAULT_TIMEOUT).await
    }

    pub async fn deck_names(&self) -> Result<Vec<String>, AnkiError> {
        self.request("deckNames", json!({}), DEFAULT_TIMEOUT).await
    }

    pub async fn model_names(&self) -> Result<Vec<String>, AnkiError> {
        self.request("modelNames", json!({}), DEFAULT_TIMEOUT).await
    }

    /// Creates a deck; fails if a deck with the same name already exists.
    pub async fn create_deck(&self, name: &str) -> Result<i64, AnkiError> {
        let name = name.trim();
        if name.is_empty() || name.chars().count() > 100 {
            return Err(AnkiError::Validation(
                "Deck name must be 1-100 characters".into(),
            ));
        }
        if self.deck_names().await?.iter().any(|d| d == name) {
            return Err(AnkiError::Validation(format!(
                "Deck '{name}' already exists"
            )));
        }
        self.request("createDeck", json!({ "deck": name }), DEFAULT_TIMEOUT)
            .await
    }

    /// Deletes a deck; fails if it does not exist.
    pub async fn delete_deck(&self, name: &str, cards_too: bool) -> Result<(), AnkiError> {
        self.assert_deck_exists(name).await?;
        self.request::<Value>(
            "deleteDecks",
            json!({ "decks": [name], "cardsToo": cards_too }),
            DEFAULT_TIMEOUT,
        )
        .await
        .map(|_| ())
    }

    /// Adds a note after checking that the deck and note type exist.
    pub async fn add_note(
        &self,
        deck_name: &str,
        model_name: &str,
        fields: &HashMap<String, String>,
        tags: &[String],
    ) -> Result<i64, AnkiError> {
        self.assert_deck_exists(deck_name).await?;
        if !self.model_names().await?.iter().any(|m| m == model_name) {
            return Err(AnkiError::Validation(format!(
                "Model '{model_name}' does not exist"
            )));
        }
        self.request(
            "addNote",
            json!({ "note": {
                "deckName": deck_name,
                "modelName": model_name,
                "fields": fields,
                "tags": tags,
            }}),
            DEFAULT_TIMEOUT,
        )
        .await
    }

    /// Due cards for a deck (or every deck), limited to `limit` (1-100).
    pub async fn due_cards(&self, deck: Option<&str>, limit: usize) -> Result<DueCards, AnkiError> {
        if !(1..=100).contains(&limit) {
            return Err(AnkiError::Validation(
                "limit must be between 1 and 100".into(),
            ));
        }
        let query = match deck {
            Some(deck) => format!("deck:\"{deck}\" is:due"),
            None => "is:due".to_string(),
        };
        let ids: Vec<i64> = self
            .request("findCards", json!({ "query": query }), DEFAULT_TIMEOUT)
            .await?;
        let total = ids.len();
        let selected: Vec<i64> = ids.into_iter().take(limit).collect();
        let cards: Vec<Value> = if selected.is_empty() {
            Vec::new()
        } else {
            self.request("cardsInfo", json!({ "cards": selected }), DEFAULT_TIMEOUT)
                .await?
        };
        Ok(DueCards { cards, total })
    }

    /// Records an answer (ease 1-4) for a card.
    pub async fn answer_card(&self, card_id: i64, ease: u8) -> Result<(), AnkiError> {
        if !(1..=4).contains(&ease) {
            return Err(AnkiError::Validation("ease must be between 1 and 4".into()));
        }
        self.request::<Value>(
            "answerCards",
            json!({ "answers": [{ "cardId": card_id, "ease": ease }] }),
            DEFAULT_TIMEOUT,
        )
        .await
        .map(|_| ())
    }

    /// Syncs the local collection with AnkiWeb.
    pub async fn sync(&self) -> Result<(), AnkiError> {
        self.request::<Value>("sync", json!({}), SYNC_TIMEOUT)
            .await
            .map(|_| ())
    }

    /// Fails unless AnkiConnect supports every action. `purpose` completes "This
    /// AnkiConnect cannot …".
    pub async fn require_actions(&self, purpose: &str, actions: &[&str]) -> Result<(), String> {
        let supported: Reflection = self
            .request(
                "apiReflect",
                json!({ "scopes": ["actions"], "actions": actions }),
                DEFAULT_TIMEOUT,
            )
            .await
            .map_err(|e| e.to_string())?;
        let unsupported: Vec<_> = actions
            .iter()
            .copied()
            .filter(|action| !supported.actions.iter().any(|a| a == action))
            .collect();
        if unsupported.is_empty() {
            return Ok(());
        }
        Err(format!(
            "This AnkiConnect cannot {purpose}. Update the AnkiConnect add-on. Unsupported actions: {}",
            unsupported.join(", ")
        ))
    }

    async fn assert_deck_exists(&self, name: &str) -> Result<(), AnkiError> {
        if self.deck_names().await?.iter().any(|d| d == name) {
            Ok(())
        } else {
            Err(AnkiError::Validation(format!(
                "Deck '{name}' does not exist"
            )))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mockito::{Matcher, Server, ServerGuard};

    async fn mock_action(server: &mut ServerGuard, action: &str, response: Value) -> mockito::Mock {
        server
            .mock("POST", "/")
            .match_body(Matcher::PartialJson(
                json!({ "action": action, "version": API_VERSION }),
            ))
            .with_header("content-type", "application/json")
            .with_body(response.to_string())
            .create_async()
            .await
    }

    #[tokio::test]
    async fn returns_result_on_success() {
        let mut server = Server::new_async().await;
        let mock = mock_action(
            &mut server,
            "deckNames",
            json!({ "result": ["Default", "Rust"], "error": null }),
        )
        .await;
        let client = AnkiClient::new(server.url());

        assert_eq!(client.deck_names().await.unwrap(), vec!["Default", "Rust"]);
        mock.assert_async().await;
    }

    #[tokio::test]
    async fn maps_anki_error_field() {
        let mut server = Server::new_async().await;
        mock_action(
            &mut server,
            "version",
            json!({ "result": null, "error": "boom" }),
        )
        .await;
        let client = AnkiClient::new(server.url());

        assert_eq!(client.version().await, Err(AnkiError::Anki("boom".into())));
    }

    #[tokio::test]
    async fn reports_unreachable_anki() {
        // Bind and drop a listener to get a local port with nothing listening.
        let port = std::net::TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap()
            .port();
        let url = format!("http://127.0.0.1:{port}");
        let client = AnkiClient::new(url.clone());

        assert_eq!(client.version().await, Err(AnkiError::Unreachable(url)));
    }

    #[tokio::test]
    async fn reports_invalid_response() {
        let mut server = Server::new_async().await;
        server
            .mock("POST", "/")
            .with_body("not json")
            .create_async()
            .await;
        let client = AnkiClient::new(server.url());

        assert!(matches!(
            client.version().await,
            Err(AnkiError::InvalidResponse(_))
        ));
    }

    #[tokio::test]
    async fn create_deck_rejects_existing_deck() {
        let mut server = Server::new_async().await;
        mock_action(
            &mut server,
            "deckNames",
            json!({ "result": ["Rust"], "error": null }),
        )
        .await;
        let create = mock_action(
            &mut server,
            "createDeck",
            json!({ "result": 1, "error": null }),
        )
        .await
        .expect(0);
        let client = AnkiClient::new(server.url());

        assert_eq!(
            client.create_deck("Rust").await,
            Err(AnkiError::Validation("Deck 'Rust' already exists".into()))
        );
        create.assert_async().await;
    }

    #[tokio::test]
    async fn create_deck_creates_new_deck() {
        let mut server = Server::new_async().await;
        mock_action(
            &mut server,
            "deckNames",
            json!({ "result": ["Default"], "error": null }),
        )
        .await;
        let create = server
            .mock("POST", "/")
            .match_body(Matcher::PartialJson(
                json!({ "action": "createDeck", "params": { "deck": "Rust" } }),
            ))
            .with_body(json!({ "result": 42, "error": null }).to_string())
            .create_async()
            .await;
        let client = AnkiClient::new(server.url());

        assert_eq!(client.create_deck("  Rust ").await, Ok(42));
        create.assert_async().await;
    }

    #[tokio::test]
    async fn delete_deck_requires_existing_deck() {
        let mut server = Server::new_async().await;
        mock_action(
            &mut server,
            "deckNames",
            json!({ "result": ["Default"], "error": null }),
        )
        .await;
        let client = AnkiClient::new(server.url());

        assert_eq!(
            client.delete_deck("Missing", false).await,
            Err(AnkiError::Validation(
                "Deck 'Missing' does not exist".into()
            ))
        );
    }

    #[tokio::test]
    async fn add_note_checks_model_and_sends_note() {
        let mut server = Server::new_async().await;
        mock_action(
            &mut server,
            "deckNames",
            json!({ "result": ["Rust"], "error": null }),
        )
        .await;
        mock_action(
            &mut server,
            "modelNames",
            json!({ "result": ["Basic"], "error": null }),
        )
        .await;
        let add = server
            .mock("POST", "/")
            .match_body(Matcher::PartialJson(json!({
                "action": "addNote",
                "params": { "note": {
                    "deckName": "Rust",
                    "modelName": "Basic",
                    "fields": { "Front": "Q", "Back": "A" },
                    "tags": ["lang"]
                }}
            })))
            .with_body(json!({ "result": 7, "error": null }).to_string())
            .create_async()
            .await;
        let client = AnkiClient::new(server.url());
        let fields = HashMap::from([
            ("Front".to_string(), "Q".to_string()),
            ("Back".to_string(), "A".to_string()),
        ]);

        assert_eq!(
            client
                .add_note("Rust", "Basic", &fields, &["lang".to_string()])
                .await,
            Ok(7)
        );
        assert_eq!(
            client.add_note("Rust", "Cloze2", &fields, &[]).await,
            Err(AnkiError::Validation(
                "Model 'Cloze2' does not exist".into()
            ))
        );
        add.assert_async().await;
    }

    #[tokio::test]
    async fn due_cards_limits_and_reports_total() {
        let mut server = Server::new_async().await;
        server
            .mock("POST", "/")
            .match_body(Matcher::PartialJson(
                json!({ "action": "findCards", "params": { "query": "deck:\"Rust\" is:due" } }),
            ))
            .with_body(json!({ "result": [1, 2, 3], "error": null }).to_string())
            .create_async()
            .await;
        let info = server
            .mock("POST", "/")
            .match_body(Matcher::PartialJson(
                json!({ "action": "cardsInfo", "params": { "cards": [1, 2] } }),
            ))
            .with_body(
                json!({ "result": [{ "cardId": 1 }, { "cardId": 2 }], "error": null }).to_string(),
            )
            .create_async()
            .await;
        let client = AnkiClient::new(server.url());

        let due = client.due_cards(Some("Rust"), 2).await.unwrap();
        assert_eq!(due.total, 3);
        assert_eq!(
            due.cards,
            vec![json!({ "cardId": 1 }), json!({ "cardId": 2 })]
        );
        info.assert_async().await;
        assert!(matches!(
            client.due_cards(None, 0).await,
            Err(AnkiError::Validation(_))
        ));
    }

    #[tokio::test]
    async fn due_cards_skips_cards_info_when_nothing_is_due() {
        let mut server = Server::new_async().await;
        mock_action(
            &mut server,
            "findCards",
            json!({ "result": [], "error": null }),
        )
        .await;
        let info = mock_action(
            &mut server,
            "cardsInfo",
            json!({ "result": [], "error": null }),
        )
        .await
        .expect(0);
        let client = AnkiClient::new(server.url());

        assert_eq!(
            client.due_cards(None, 20).await,
            Ok(DueCards {
                cards: vec![],
                total: 0
            })
        );
        info.assert_async().await;
    }

    #[tokio::test]
    async fn answer_card_validates_ease() {
        let mut server = Server::new_async().await;
        let answer = server
            .mock("POST", "/")
            .match_body(Matcher::PartialJson(json!({ "action": "answerCards", "params": { "answers": [{ "cardId": 5, "ease": 3 }] } })))
            .with_body(json!({ "result": [true], "error": null }).to_string())
            .create_async()
            .await;
        let client = AnkiClient::new(server.url());

        assert_eq!(client.answer_card(5, 3).await, Ok(()));
        assert!(matches!(
            client.answer_card(5, 0).await,
            Err(AnkiError::Validation(_))
        ));
        answer.assert_async().await;
    }
}
