//! Choosing cards for a study session and answering them.

use std::collections::HashMap;

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::collect::read_media;
use super::{deck_search, AnkiClient, AnkiError, DEFAULT_TIMEOUT};

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StudyCards {
    /// Raw `cardsInfo` entries, passed through unchanged: due cards, then new ones.
    pub cards: Vec<Value>,
    /// Due cards in the deck before applying the limit.
    pub due: usize,
    /// New cards Anki still allows today, before applying the limit.
    pub new: usize,
}

/// The `queue` of cards whose `due` is a time today, in seconds since 1970.
const LEARNING_TODAY: i64 = 1;

#[derive(Deserialize)]
struct CardState {
    queue: i64,
    due: i64,
}

#[derive(Deserialize)]
struct DeckStats {
    new_count: usize,
}

impl AnkiClient {
    /// Up to `limit` (1-100) cards of a deck: due cards first, then new cards
    /// within the daily limit of the deck's options.
    pub async fn study_cards(&self, deck: &str, limit: usize) -> Result<StudyCards, AnkiError> {
        if !(1..=100).contains(&limit) {
            return Err(AnkiError::Validation(
                "limit must be between 1 and 100".into(),
            ));
        }
        // getDeckStats creates a deck that does not exist.
        self.assert_deck_exists(deck).await?;
        let mut ids = self.find_cards(&deck_search(deck, "is:due")).await?;
        let due = ids.len();

        // The search alone knows nothing of the daily limit.
        let stats: HashMap<String, DeckStats> = self
            .request("getDeckStats", json!({ "decks": [deck] }), DEFAULT_TIMEOUT)
            .await?;
        let allowed = stats.values().next().map_or(0, |deck| deck.new_count);
        let mut new = Vec::new();
        if allowed > 0 {
            new = self
                .find_cards(&deck_search(deck, "is:new -is:suspended -is:buried"))
                .await?;
            // IDs are creation times, so the oldest cards come first.
            new.sort_unstable();
            new.truncate(allowed);
        }
        let new_count = new.len();
        ids.extend(new);
        ids.truncate(limit);

        let cards = if ids.is_empty() {
            Vec::new()
        } else {
            self.request("cardsInfo", json!({ "cards": ids }), DEFAULT_TIMEOUT)
                .await?
        };
        Ok(StudyCards {
            cards,
            due,
            new: new_count,
        })
    }

    async fn find_cards(&self, query: &str) -> Result<Vec<i64>, AnkiError> {
        self.request("findCards", json!({ "query": query }), DEFAULT_TIMEOUT)
            .await
    }

    /// Records an answer (ease 1-4) for a card. Returns when the card is due
    /// again, in milliseconds since 1970, if Anki keeps it in learning today.
    pub async fn answer_card(&self, card_id: i64, ease: u8) -> Result<Option<i64>, AnkiError> {
        if !(1..=4).contains(&ease) {
            return Err(AnkiError::Validation("ease must be between 1 and 4".into()));
        }
        let recorded: Vec<bool> = self
            .request(
                "answerCards",
                json!({ "answers": [{ "cardId": card_id, "ease": ease }] }),
                DEFAULT_TIMEOUT,
            )
            .await?;
        if recorded.first() != Some(&true) {
            return Err(AnkiError::Validation(
                "This card no longer exists in Anki".into(),
            ));
        }
        // The answer is recorded, so a failure here must not invite a second one.
        let cards: Vec<CardState> = self
            .request("cardsInfo", json!({ "cards": [card_id] }), DEFAULT_TIMEOUT)
            .await
            .unwrap_or_default();
        Ok(cards
            .first()
            .filter(|card| card.queue == LEARNING_TODAY)
            .map(|card| card.due * 1000))
    }

    /// A file in Anki's media folder as base64, or `None` when it is missing.
    pub async fn card_media(&self, name: &str) -> Result<Option<String>, AnkiError> {
        if name.is_empty() || name.contains(['/', '\\']) {
            return Ok(None);
        }
        Ok(read_media(self, name)
            .await?
            .map(|bytes| STANDARD.encode(bytes)))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use mockito::{Matcher, Mock, Server, ServerGuard};

    async fn mock(server: &mut ServerGuard, action: &str, params: Value, result: Value) -> Mock {
        server
            .mock("POST", "/")
            .match_body(Matcher::PartialJson(
                json!({ "action": action, "params": params }),
            ))
            .with_body(json!({ "result": result, "error": null }).to_string())
            .create_async()
            .await
    }

    /// A deck "Rust" with the given due and new cards and remaining new limit.
    async fn deck(server: &mut ServerGuard, due: Value, new: Value, allowed: usize) {
        mock(server, "deckNames", json!({}), json!(["Rust"])).await;
        let query = |rest: &str| json!({ "query": format!("deck:\"Rust\" ({rest})") });
        mock(server, "findCards", query("is:due"), due).await;
        let unseen = query("is:new -is:suspended -is:buried");
        mock(server, "findCards", unseen, new).await;
        let stats = json!({ "1": { "deck_id": 1, "name": "Rust", "new_count": allowed } });
        mock(server, "getDeckStats", json!({ "decks": ["Rust"] }), stats).await;
    }

    #[tokio::test]
    async fn fills_the_session_with_new_cards_after_due_ones() {
        let mut server = Server::new_async().await;
        deck(&mut server, json!([9, 8]), json!([5, 3, 4]), 2).await;
        let cards = json!([{ "cardId": 9 }, { "cardId": 8 }, { "cardId": 3 }]);
        let info = mock(
            &mut server,
            "cardsInfo",
            json!({ "cards": [9, 8, 3] }),
            cards.clone(),
        )
        .await;
        let client = AnkiClient::new(server.url());

        let study = client.study_cards("Rust", 3).await.unwrap();
        assert_eq!((study.due, study.new), (2, 2));
        assert_eq!(json!(study.cards), cards);
        info.assert_async().await;
    }

    #[tokio::test]
    async fn respects_a_used_up_new_limit() {
        let mut server = Server::new_async().await;
        deck(&mut server, json!([]), json!([1, 2]), 0).await;
        let info = mock(&mut server, "cardsInfo", json!({}), json!([]))
            .await
            .expect(0);
        let client = AnkiClient::new(server.url());

        let empty = StudyCards {
            cards: vec![],
            due: 0,
            new: 0,
        };
        assert_eq!(client.study_cards("Rust", 20).await, Ok(empty));
        info.assert_async().await;
    }

    #[tokio::test]
    async fn never_asks_for_the_stats_of_a_missing_deck() {
        let mut server = Server::new_async().await;
        deck(&mut server, json!([]), json!([]), 0).await;
        let stats = mock(&mut server, "getDeckStats", json!({}), json!({}))
            .await
            .expect(0);
        let client = AnkiClient::new(server.url());

        for (deck, limit) in [("Gone", 20), ("Rust", 0), ("Rust", 101)] {
            assert!(matches!(
                client.study_cards(deck, limit).await,
                Err(AnkiError::Validation(_))
            ));
        }
        stats.assert_async().await;
    }

    #[tokio::test]
    async fn card_media_reads_only_the_media_folder() {
        let mut server = Server::new_async().await;
        let file = |name: &str| json!({ "filename": name });
        mock(
            &mut server,
            "retrieveMediaFile",
            file("a b.png"),
            json!("iVBO"),
        )
        .await;
        mock(
            &mut server,
            "retrieveMediaFile",
            file("gone.png"),
            json!(false),
        )
        .await;
        let client = AnkiClient::new(server.url());

        let found = client.card_media("a b.png").await;
        assert_eq!(found, Ok(Some("iVBO".into())));
        for name in ["gone.png", "", "../a b.png", "x\\a b.png"] {
            assert_eq!(client.card_media(name).await, Ok(None));
        }
    }

    #[tokio::test]
    async fn answer_card_reports_answers_anki_did_not_record() {
        let mut server = Server::new_async().await;
        let answers = |id: i64| json!({ "answers": [{ "cardId": id, "ease": 3 }] });
        mock(&mut server, "answerCards", answers(5), json!([true])).await;
        let again = json!({ "answers": [{ "cardId": 5, "ease": 1 }] });
        mock(&mut server, "answerCards", again, json!([true])).await;
        mock(&mut server, "answerCards", answers(6), json!([false])).await;
        let client = AnkiClient::new(server.url());

        // Recorded, although the card's new state cannot be read.
        assert_eq!(client.answer_card(5, 3).await, Ok(None));
        let card = |queue: i64, due: i64| json!([{ "cardId": 5, "queue": queue, "due": due }]);
        for (state, due) in [
            (card(1, 1_798_051_656), Some(1_798_051_656_000)),
            (card(2, 3), None),
            (json!([{}]), None),
        ] {
            mock(&mut server, "cardsInfo", json!({ "cards": [5] }), state).await;
            assert_eq!(client.answer_card(5, 1).await, Ok(due));
        }
        for (card, ease) in [(6, 3), (5, 0), (5, 5)] {
            assert!(matches!(
                client.answer_card(card, ease).await,
                Err(AnkiError::Validation(_))
            ));
        }
    }
}
