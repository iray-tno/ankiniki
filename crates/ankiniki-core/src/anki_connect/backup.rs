//! Deck packages (`.apkg`) as backups. AnkiConnect writes them, with scheduling,
//! review history and media. Same rules as `anki-backup.ts` in `@ankiniki/shared`.

use std::collections::BTreeSet;
use std::time::Duration;

use serde::Deserialize;
use serde_json::json;

use super::{deck_search, AnkiClient, AnkiError, READ_TIMEOUT};

/// Writing a package copies all media of the deck.
pub(super) const PACKAGE_TIMEOUT: Duration = Duration::from_secs(600);

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CardDeck {
    deck_name: String,
}

fn is_inside(deck: &str, parent: &str) -> bool {
    deck.strip_prefix(parent)
        .is_some_and(|rest| rest.starts_with("::"))
}

impl AnkiClient {
    async fn decks_of_cards(&self, query: &str) -> Result<Vec<String>, AnkiError> {
        let ids = self.find_cards(query).await?;
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let cards: Vec<CardDeck> = self
            .request("cardsInfo", json!({ "cards": ids }), READ_TIMEOUT)
            .await?;
        Ok(cards.into_iter().map(|card| card.deck_name).collect())
    }

    /// The fewest decks whose packages contain every card of the notes.
    pub async fn decks_of_notes(&self, notes: &[i64]) -> Result<Vec<String>, AnkiError> {
        if notes.is_empty() {
            return Ok(Vec::new());
        }
        let ids: Vec<_> = notes.iter().map(i64::to_string).collect();
        let query = format!("nid:{}", ids.join(","));
        let decks: BTreeSet<_> = self.decks_of_cards(&query).await?.into_iter().collect();
        // A package includes the subdecks.
        Ok(decks
            .iter()
            .filter(|deck| !decks.iter().any(|other| is_inside(deck, other)))
            .cloned()
            .collect())
    }

    /// How many cards of a deck its package leaves out: those a filtered deck
    /// has borrowed at the moment, unless that is part of the deck as well.
    pub async fn cards_missing_from_package(&self, deck: &str) -> Result<usize, AnkiError> {
        let search = deck_search(deck, "deck:filtered");
        let holders = self.decks_of_cards(&search).await?;
        Ok(holders
            .iter()
            .filter(|holder| *holder != deck && !is_inside(holder, deck))
            .count())
    }

    /// Has Anki write a deck with its subdecks and scheduling to `path`, which
    /// is a path on the computer Anki runs on.
    pub async fn export_package(&self, deck: &str, path: &str) -> Result<(), AnkiError> {
        let written: bool = self
            .request(
                "exportPackage",
                json!({ "deck": deck, "path": path, "includeSched": true }),
                PACKAGE_TIMEOUT,
            )
            .await?;
        if written {
            Ok(())
        } else {
            Err(AnkiError::Validation(format!(
                "Anki could not export the deck \"{deck}\""
            )))
        }
    }
}
