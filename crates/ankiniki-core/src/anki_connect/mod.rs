//! AnkiConnect client, and exporting and importing exchange archives with it.
//! Needs the `anki-connect` feature.

mod apply;
mod backup;
mod collect;
mod notes;
mod plan;
#[cfg(feature = "sqlite")]
mod restore;
mod study;
mod undo;
mod update;

pub use apply::{apply_import, AddedNote, Failure, ImportResult, Step, APPLY_ACTIONS};
pub use collect::{collect_archive, CollectOptions, EXPORT_ACTIONS};
pub use notes::{FieldEdit, Note, NoteEdit, NoteField, NotePage, TagsEdit};
pub use plan::{plan_import_with, PLAN_ACTIONS};
#[cfg(feature = "sqlite")]
pub use restore::RestorePlan;
pub use study::StudyCards;
pub use undo::{apply_undo, plan_undo_with, UndoFailure, UndoResult};
pub use update::{
    apply_update, plan_update_with, UpdateResult, UpdatedNote, UPDATE_ACTIONS, UPDATE_PLAN_ACTIONS,
};

use serde::de::DeserializeOwned;
use serde::Deserialize;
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

/// An Anki search for the notes or cards in a deck and its subdecks, narrowed by
/// `query` unless that is empty. Matches `deckSearch` in `@ankiniki/shared`.
///
/// Unescaped, `_` and `*` would also match other decks; without parentheses, an
/// "or" in the query would leave the deck.
fn deck_search(deck: &str, query: &str) -> String {
    let mut search = String::from("deck:\"");
    for c in deck.chars() {
        if matches!(c, '\\' | '"' | '*' | '_') {
            search.push('\\');
        }
        search.push(c);
    }
    search.push('"');
    let query = query.trim();
    if !query.is_empty() {
        search = format!("{search} ({query})");
    }
    search
}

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

    /// The deck every collection has. It cannot be deleted or filtered, but it
    /// can be renamed, so it is found by its ID.
    pub async fn default_deck_name(&self) -> Result<String, AnkiError> {
        let decks: HashMap<String, i64> = self
            .request("deckNamesAndIds", json!({}), DEFAULT_TIMEOUT)
            .await?;
        let found = decks.into_iter().find(|(_, id)| *id == 1);
        found
            .map(|(name, _)| name)
            .ok_or_else(|| AnkiError::InvalidResponse("the default deck is not listed".into()))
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

    // Keep in step with the `deckSearch` tests in packages/shared.
    #[test]
    fn deck_search_matches_only_the_named_deck() {
        let plain = r#"deck:"a\_b\*::\"c\"\\d""#;
        assert_eq!(deck_search(r#"a_b*::"c"\d"#, " "), plain);
        assert_eq!(deck_search("A", " x or y "), r#"deck:"A" (x or y)"#);
    }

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
}
