//! Which decks a backup needs, and what it leaves out.
#![cfg(feature = "anki-connect")]

#[path = "support/fake_anki.rs"]
mod fake_anki;

use ankiniki_core::anki_connect::AnkiClient;
use fake_anki::fake_anki;

#[tokio::test]
async fn finds_the_fewest_decks_that_hold_the_notes() {
    let (server, anki) = fake_anki().await;
    let client = AnkiClient::new(server.url());
    anki.lock().unwrap().cards = [(0, "A::B"), (0, "A"), (1, "A::B::C"), (1, "AB"), (2, "Z")]
        .map(|(note, deck)| (note, 0, deck.into()))
        .to_vec();

    assert_eq!(client.decks_of_notes(&[1, 2]).await.unwrap(), ["A", "AB"]);
    assert!(client.decks_of_notes(&[]).await.unwrap().is_empty());
}

#[tokio::test]
async fn counts_the_cards_a_filtered_deck_has_borrowed() {
    let (server, anki) = fake_anki().await;
    let client = AnkiClient::new(server.url());
    anki.lock().unwrap().cards = ["Cram", "A", "A::Cram"]
        .map(|deck| (0, 0, deck.into()))
        .to_vec();
    assert_eq!(client.cards_missing_from_package("A").await, Ok(0));
    anki.lock().unwrap().borrowed = vec![1, 3];
    assert_eq!(client.cards_missing_from_package("A").await, Ok(1));
}
