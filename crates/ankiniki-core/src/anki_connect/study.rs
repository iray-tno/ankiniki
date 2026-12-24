//! Choosing cards for a study session and answering them.

use std::collections::{BTreeSet, HashMap};

use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use super::collect::read_media;
use super::{deck_search, AnkiClient, AnkiError, DEFAULT_TIMEOUT};
use crate::card_sounds::{card_sounds, CardSounds, RenderedCard};
use crate::import_plan::ModelDefinition;

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StudyCards {
    /// Raw `cardsInfo` entries, passed through unchanged: due cards, then new ones.
    pub cards: Vec<Value>,
    /// Due cards in the deck before applying the limit.
    pub due: usize,
    /// New cards Anki still allows today, before applying the limit.
    pub new: usize,
    /// The audio files of the cards that have any, by card ID. A card with audio
    /// is left out when Anki did not return its note type.
    pub sounds: HashMap<i64, StudySounds>,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct StudySounds {
    #[serde(flatten)]
    pub files: CardSounds,
    /// Whether the options of the card's own deck, which may be a subdeck of the
    /// studied one, play audio when a side is shown.
    pub autoplay: bool,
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

#[derive(Deserialize)]
struct DeckConfig {
    autoplay: bool,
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

        let cards: Vec<Value> = if ids.is_empty() {
            Vec::new()
        } else {
            self.request("cardsInfo", json!({ "cards": ids }), DEFAULT_TIMEOUT)
                .await?
        };
        let sounds = self.sounds(&cards).await;
        Ok(StudyCards {
            cards,
            due,
            new: new_count,
            sounds,
        })
    }

    /// Cards can be studied without their audio, so failures leave it out.
    async fn sounds(&self, cards: &[Value]) -> HashMap<i64, StudySounds> {
        let cards: Vec<_> = cards
            .iter()
            .filter_map(|card| RenderedCard::deserialize(card).ok())
            .filter(RenderedCard::has_sounds)
            .collect();
        let names: BTreeSet<_> = cards.iter().map(|card| &card.model_name).collect();
        if names.is_empty() {
            return HashMap::new();
        }
        let models: Vec<ModelDefinition> = self
            .request(
                "findModelsByName",
                json!({ "modelNames": names }),
                DEFAULT_TIMEOUT,
            )
            .await
            .unwrap_or_default();
        let mut autoplay = HashMap::new();
        let mut sounds = HashMap::new();
        for card in &cards {
            let Some(model) = models.iter().find(|m| m.name == card.model_name) else {
                continue;
            };
            let deck = card.deck_name.as_str();
            if !autoplay.contains_key(deck) {
                autoplay.insert(deck, self.autoplay(deck).await);
            }
            let sound = StudySounds {
                files: card_sounds(card, model),
                autoplay: autoplay[deck],
            };
            sounds.insert(card.card_id, sound);
        }
        sounds
    }

    /// Anki's default when the options cannot be read, as for a filtered deck.
    async fn autoplay(&self, deck: &str) -> bool {
        self.request("getDeckConfig", json!({ "deck": deck }), DEFAULT_TIMEOUT)
            .await
            .map_or(true, |config: DeckConfig| config.autoplay)
    }

    pub(super) async fn find_cards(&self, query: &str) -> Result<Vec<i64>, AnkiError> {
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
    async fn finds_the_audio_files_of_the_cards() {
        let mut server = Server::new_async().await;
        deck(&mut server, json!([1, 2, 3, 4]), json!([]), 0).await;
        let card = |id: i64, deck: &str, question: &str| {
            json!({
                "cardId": id,
                "deckName": deck,
                "ord": 0,
                "modelName": "Listening",
                "fields": { "Audio": { "value": "[sound:a.mp3]", "order": 0 } },
                "question": question,
                "answer": question,
            })
        };
        let mark = "[anki:play:q:0]";
        let cards = json!([
            card(1, "Rust", mark),
            card(2, "Rust", "none"),
            card(3, "Rust::Quiet", mark),
            card(4, "Filtered", mark),
        ]);
        mock(&mut server, "cardsInfo", json!({}), cards).await;
        let client = AnkiClient::new(server.url());

        // Without the note type, the cards are still returned.
        let study = client.study_cards("Rust", 20).await.unwrap();
        assert_eq!((study.cards.len(), study.sounds.len()), (4, 0));

        let model = json!([{
            "name": "Listening", "type": 0, "css": "", "flds": [],
            "tmpls": [{ "name": "Card 1", "ord": 0, "qfmt": "{{Audio}}", "afmt": "{{FrontSide}}" }],
        }]);
        let names = json!({ "modelNames": ["Listening"] });
        mock(&mut server, "findModelsByName", names, model).await;
        for (deck, options) in [
            ("Rust", json!({ "autoplay": true })),
            ("Rust::Quiet", json!({ "autoplay": false })),
            ("Filtered", json!(false)),
        ] {
            mock(
                &mut server,
                "getDeckConfig",
                json!({ "deck": deck }),
                options,
            )
            .await;
        }
        let study = client.study_cards("Rust", 20).await.unwrap();
        let sounds =
            |autoplay| json!({ "question": ["a.mp3"], "answer": [], "autoplay": autoplay });
        assert_eq!(
            json!(study.sounds),
            json!({ "1": sounds(true), "3": sounds(false), "4": sounds(true) })
        );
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
            sounds: HashMap::new(),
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
