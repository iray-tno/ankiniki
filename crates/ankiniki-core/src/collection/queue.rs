//! What to study now, and recording answers.

use std::collections::{BTreeSet, HashSet};

use fsrs::MemoryState;
use indexmap::IndexMap;
use rusqlite::{params, OptionalExtension, Row, TransactionBehavior};
use serde::Serialize;

use super::schedule::{CardState, SCHEDULER};
use super::{describe, Clock, Collection, Rating, State};
use crate::archive::Model;
use crate::card_render::{render_card, CardHtml, CardSource};

/// Anki's default for new cards a day. It counts within the studied deck.
const NEW_PER_DAY: usize = 20;
/// How long before its time a learning card may be shown when nothing else is
/// left; Anki's default.
const LEARN_AHEAD: i64 = 20 * 60 * 1000;

/// Cards left today.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
pub struct StudyCounts {
    pub new: usize,
    pub learning: usize,
    pub review: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DeckSummary {
    pub name: String,
    /// All cards, with those of subdecks.
    pub cards: usize,
    #[serde(flatten)]
    pub counts: StudyCounts,
}

/// How long until a card is shown again.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Due {
    Minutes(i64),
    Days(i64),
}

#[derive(Debug, Clone, PartialEq)]
pub struct StudyCard {
    pub card_id: i64,
    /// To be given back with the answer.
    pub version: i64,
    pub ord: u64,
    pub state: State,
    pub fields: IndexMap<String, String>,
    /// `None` when the template cannot be rendered.
    pub html: Option<CardHtml>,
    /// For each rating, from "again" to "easy".
    pub due: [Due; 4],
}

struct Queued {
    id: i64,
    note_id: i64,
    deck: String,
    state: State,
    due_at: i64,
}

/// Cards that may be studied today, and the decks of those started today.
struct Today {
    cards: Vec<Queued>,
    started: Vec<String>,
}

#[derive(Default)]
struct Queue {
    /// When it is due, and the card; soonest first.
    learning: Vec<(i64, i64)>,
    review: Vec<i64>,
    new: Vec<i64>,
}

impl Queue {
    /// Shows one card a day per note, so that none gives another away.
    fn of(deck: &str, today: &Today) -> Self {
        let mut queue = Self::default();
        let mut notes = HashSet::new();
        let inside = || today.cards.iter().filter(|card| is_in(&card.deck, deck));
        for card in inside().filter(|card| card.state.has_steps()) {
            queue.learning.push((card.due_at, card.id));
            notes.insert(card.note_id);
        }
        queue.learning.sort_unstable();
        for card in inside().filter(|card| card.state == State::Review) {
            if notes.insert(card.note_id) {
                queue.review.push(card.id);
            }
        }
        let started = today.started.iter().filter(|name| is_in(name, deck));
        let left = NEW_PER_DAY.saturating_sub(started.count());
        for card in inside().filter(|card| card.state == State::New) {
            if queue.new.len() < left && notes.insert(card.note_id) {
                queue.new.push(card.id);
            }
        }
        queue
    }

    fn counts(&self) -> StudyCounts {
        StudyCounts {
            new: self.new.len(),
            learning: self.learning.len(),
            review: self.review.len(),
        }
    }

    /// Learning cards that are due, then reviews, then new cards, then learning
    /// cards that are nearly due.
    fn next(&self, clock: Clock) -> Option<i64> {
        let learning = |until: i64| {
            let first = self.learning.first().filter(|(due_at, _)| *due_at <= until);
            first.map(|(_, id)| *id)
        };
        learning(clock.now)
            .or_else(|| self.review.first().copied())
            .or_else(|| self.new.first().copied())
            .or_else(|| learning(clock.now + LEARN_AHEAD))
    }
}

fn is_in(deck: &str, parent: &str) -> bool {
    deck.strip_prefix(parent)
        .is_some_and(|rest| rest.is_empty() || rest.starts_with("::"))
}

fn state(row: &Row) -> rusqlite::Result<State> {
    let name: String = row.get("state")?;
    State::parse(&name).ok_or_else(|| {
        rusqlite::Error::ToSqlConversionFailure(format!("unknown card state {name}").into())
    })
}

fn card_state(row: &Row) -> rusqlite::Result<CardState> {
    let number = |column: &str| -> rusqlite::Result<Option<f32>> {
        Ok(row.get::<_, Option<f64>>(column)?.map(|n| n as f32))
    };
    let memory = match (
        number("stability")?,
        number("difficulty")?,
        number("stability_fast")?,
    ) {
        (Some(stability), Some(difficulty), Some(stability_fast)) => Some(MemoryState {
            stability,
            difficulty,
            stability_fast,
        }),
        _ => None,
    };
    Ok(CardState {
        state: state(row)?,
        step: row.get::<_, i64>("step")?.try_into().unwrap_or(0),
        due_at: row.get("due_at")?,
        due_day: row.get("due_day")?,
        memory,
        last_day: row.get("last_day")?,
        lapses: row.get("lapses")?,
    })
}

impl Collection {
    /// A card also waits when another card of its note was answered today.
    fn today(&self, clock: Clock) -> rusqlite::Result<Today> {
        let today = clock.day();
        let cards = self
            .db
            .prepare_cached(
                "select id, note_id, deck, state, due_at from cards
                 where not hidden and (
                   state in ('learning', 'relearning')
                   or (state = 'new' or due_day <= ?1) and note_id not in (
                     select sibling.note_id from reviews join cards sibling on card_id = sibling.id
                     where day = ?1 and sibling.id <> cards.id))
                 order by due_day, id",
            )?
            .query_map([today], |row| {
                Ok(Queued {
                    id: row.get("id")?,
                    note_id: row.get("note_id")?,
                    deck: row.get("deck")?,
                    state: state(row)?,
                    due_at: row.get("due_at")?,
                })
            })?
            .collect::<Result<_, _>>()?;
        let started = self
            .db
            .prepare_cached(
                "select deck from reviews join cards on cards.id = card_id
                 where day = ? and state_before = 'new'",
            )?
            .query_map([today], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        Ok(Today { cards, started })
    }

    /// Every deck with cards, and the decks above them.
    pub fn decks(&self, clock: Clock) -> Result<Vec<DeckSummary>, String> {
        let cards: Vec<(String, i64)> = self
            .db
            .prepare_cached("select deck, count(*) from cards where not hidden group by deck")
            .and_then(|mut decks| {
                let decks = decks.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?;
                decks.collect()
            })
            .map_err(describe)?;
        let mut names = BTreeSet::new();
        for (deck, _) in &cards {
            names.extend(deck.match_indices("::").map(|(end, _)| &deck[..end]));
            names.insert(deck);
        }
        let today = self.today(clock).map_err(describe)?;
        let summary = |name: &str| DeckSummary {
            name: name.to_owned(),
            cards: cards
                .iter()
                .filter(|(deck, _)| is_in(deck, name))
                .map(|(_, count)| *count as usize)
                .sum(),
            counts: Queue::of(name, &today).counts(),
        };
        Ok(names.into_iter().map(summary).collect())
    }

    /// The card to study now, if any, and what is left in the deck today.
    pub fn next_card(
        &self,
        deck: &str,
        clock: Clock,
    ) -> Result<(Option<StudyCard>, StudyCounts), String> {
        let queue = Queue::of(deck, &self.today(clock).map_err(describe)?);
        let card = queue.next(clock).map(|id| self.study_card(id, clock));
        Ok((card.transpose()?, queue.counts()))
    }

    fn study_card(&self, card_id: i64, clock: Clock) -> Result<StudyCard, String> {
        let (card, version, ord, deck, [fields, tags, model]) = self
            .db
            .query_row(
                "select cards.*, fields, tags, definition from cards
                 join notes on notes.id = note_id join models on models.id = model_id
                 where cards.id = ?",
                [card_id],
                |row| {
                    Ok((
                        card_state(row)?,
                        row.get("version")?,
                        row.get::<_, i64>("ord")? as u64,
                        row.get::<_, String>("deck")?,
                        [
                            row.get::<_, String>("fields")?,
                            row.get("tags")?,
                            row.get("definition")?,
                        ],
                    ))
                },
            )
            .map_err(describe)?;
        let damaged = |e: serde_json::Error| format!("A note of the collection is damaged: {e}");
        let fields: IndexMap<String, String> = serde_json::from_str(&fields).map_err(damaged)?;
        let tags: Vec<String> = serde_json::from_str(&tags).map_err(damaged)?;
        let model: Model = serde_json::from_str(&model).map_err(damaged)?;
        let html = render_card(&CardSource {
            model: &model,
            fields: &fields,
            tags: &tags,
            deck_name: &deck,
            ord,
        });
        let mut due = [Due::Days(0); 4];
        for (due, rating) in due.iter_mut().zip(Rating::ALL) {
            let next = card.answer(rating, clock)?;
            *due = if next.state.has_steps() {
                Due::Minutes((next.due_at - clock.now + 59_999) / 60_000)
            } else {
                Due::Days(next.due_day - clock.day())
            };
        }
        Ok(StudyCard {
            card_id,
            version,
            ord,
            state: card.state,
            fields,
            html,
            due,
        })
    }

    /// Saves an answer and the card's next state together. `event` identifies
    /// the answer: sending it again changes nothing. An answer to a state the
    /// card no longer has is refused.
    pub fn answer(
        &mut self,
        event: &str,
        (card_id, version): (i64, i64),
        rating: Rating,
        taken_ms: u32,
        clock: Clock,
    ) -> Result<(), String> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(describe)?;
        let recorded: Option<(i64, u8)> = tx
            .query_row(
                "select card_id, rating from reviews where id = ?",
                [event],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(describe)?;
        if let Some(recorded) = recorded {
            return if recorded == (card_id, rating.number()) {
                Ok(())
            } else {
                Err("Another answer was already saved under this ID".into())
            };
        }
        let current = tx
            .query_row(
                "select * from cards where id = ? and version = ? and not hidden",
                [card_id, version],
                card_state,
            )
            .optional()
            .map_err(describe)?
            .ok_or("This card changed since it was shown. Nothing was saved.")?;
        let next = current.answer(rating, clock)?;
        tx.execute(
            "insert into reviews values (?, ?, ?, ?, ?, ?, ?, ?)",
            params![
                event,
                card_id,
                rating.number(),
                clock.now,
                clock.day(),
                taken_ms,
                current.state.name(),
                SCHEDULER
            ],
        )
        .map_err(describe)?;
        tx.execute(
            "update cards set version = version + 1, state = ?, step = ?, due_at = ?, due_day = ?,
             last_day = ?, lapses = ?, stability = ?, difficulty = ?, stability_fast = ?
             where id = ?",
            params![
                next.state.name(),
                next.step as i64,
                next.due_at,
                next.due_day,
                next.last_day,
                next.lapses,
                next.memory.map(|m| f64::from(m.stability)),
                next.memory.map(|m| f64::from(m.difficulty)),
                next.memory.map(|m| f64::from(m.stability_fast)),
                card_id
            ],
        )
        .map_err(describe)?;
        tx.commit().map_err(describe)
    }
}
