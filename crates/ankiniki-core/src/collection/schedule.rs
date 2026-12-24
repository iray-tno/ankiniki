//! When a card is shown again. FSRS with its default parameters decides the
//! intervals; short steps come before them, as in Anki's default options.
//! Changing anything here needs a new [`SCHEDULER`] name, which every review is
//! stored with.

use fsrs::{MemoryState, FSRS};
use serde::{Deserialize, Serialize};

pub(crate) const SCHEDULER: &str = "fsrs-7.0.0-default/steps-1";

const MINUTE: i64 = 60_000;
const DAY: i64 = 24 * 60 * MINUTE;
/// A day ends at 4:00, so that studying at night does not end it.
const DAY_START: i64 = 4 * 60 * MINUTE;
const LEARNING_STEPS: [i64; 2] = [MINUTE, 10 * MINUTE];
const RELEARNING_STEPS: [i64; 1] = [10 * MINUTE];
const RETENTION: f32 = 0.9;
const MAX_INTERVAL: i64 = 36_500;

/// The time of an operation. The caller gives it, so that a day can be tested
/// and follows the time zone the user is in.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Clock {
    /// Milliseconds since 1970 in UTC.
    pub now: i64,
    /// Minutes that local time is ahead of UTC.
    pub utc_offset: i32,
}

impl Clock {
    /// The study day, counted from 1970 in local time.
    pub fn day(&self) -> i64 {
        (self.now + i64::from(self.utc_offset) * MINUTE - DAY_START).div_euclid(DAY)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum State {
    New,
    Learning,
    Review,
    Relearning,
}

impl State {
    pub(crate) fn name(self) -> &'static str {
        match self {
            Self::New => "new",
            Self::Learning => "learning",
            Self::Review => "review",
            Self::Relearning => "relearning",
        }
    }

    pub(crate) fn parse(name: &str) -> Option<Self> {
        [Self::New, Self::Learning, Self::Review, Self::Relearning]
            .into_iter()
            .find(|state| state.name() == name)
    }

    pub(crate) fn has_steps(self) -> bool {
        matches!(self, Self::Learning | Self::Relearning)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Rating {
    Again,
    Hard,
    Good,
    Easy,
}

impl Rating {
    pub const ALL: [Self; 4] = [Self::Again, Self::Hard, Self::Good, Self::Easy];

    /// 1 to 4, as in Anki.
    pub fn from_number(number: u8) -> Option<Self> {
        Self::ALL.get(usize::from(number).checked_sub(1)?).copied()
    }

    pub(crate) fn number(self) -> u8 {
        self as u8 + 1
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) struct CardState {
    pub state: State,
    pub step: usize,
    /// When a card with steps is due, in milliseconds since 1970.
    pub due_at: i64,
    /// The day a card in review is due.
    pub due_day: i64,
    pub memory: Option<MemoryState>,
    pub last_day: i64,
    pub lapses: i64,
}

impl CardState {
    pub fn answer(&self, rating: Rating, clock: Clock) -> Result<Self, String> {
        let today = clock.day();
        // The clock may have been set back since the last answer.
        let elapsed = u32::try_from(today - self.last_day).unwrap_or(0);
        let next = FSRS::default()
            .next_states(self.memory, RETENTION, elapsed)
            .map_err(|e| format!("Cannot schedule the card: {e}"))?;
        let days = |interval: f32, least: i64| {
            (interval.round() as i64).clamp(least.min(MAX_INTERVAL), MAX_INTERVAL)
        };
        let in_review = self.state == State::Review;
        let hard = days(next.hard.interval, 1);
        let good = days(next.good.interval, if in_review { hard + 1 } else { 1 });
        let easy = days(next.easy.interval, good + 1);

        let answered = Self {
            memory: Some(match rating {
                Rating::Again => next.again.memory,
                Rating::Hard => next.hard.memory,
                Rating::Good => next.good.memory,
                Rating::Easy => next.easy.memory,
            }),
            last_day: today,
            ..*self
        };
        let review = |interval| Self {
            state: State::Review,
            step: 0,
            due_day: today + interval,
            ..answered
        };
        let step = |state, step, delay| Self {
            state,
            step,
            due_at: clock.now + delay,
            ..answered
        };

        if in_review {
            return Ok(match rating {
                Rating::Again => Self {
                    lapses: self.lapses + 1,
                    ..step(State::Relearning, 0, RELEARNING_STEPS[0])
                },
                Rating::Hard => review(hard),
                Rating::Good => review(good),
                Rating::Easy => review(easy),
            });
        }
        let (state, steps) = match self.state {
            State::Relearning => (State::Relearning, &RELEARNING_STEPS[..]),
            _ => (State::Learning, &LEARNING_STEPS[..]),
        };
        let at = self.step.min(steps.len() - 1);
        Ok(match rating {
            Rating::Again => step(state, 0, steps[0]),
            // On the first step, between it and the next one.
            Rating::Hard if at == 0 => {
                let next = steps.get(1).copied().unwrap_or(2 * steps[0]);
                step(state, 0, (steps[0] + next) / 2)
            }
            Rating::Hard => step(state, at, steps[at]),
            Rating::Good => match steps.get(at + 1) {
                Some(delay) => step(state, at + 1, *delay),
                None => review(good),
            },
            Rating::Easy => review(easy),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NEW: CardState = CardState {
        state: State::New,
        step: 0,
        due_at: 0,
        due_day: 0,
        memory: None,
        last_day: 0,
        lapses: 0,
    };
    /// Midnight UTC.
    const MIDNIGHT: i64 = 20_812 * DAY;

    fn clock(day: i64) -> Clock {
        Clock {
            now: MIDNIGHT + day * DAY + 12 * 60 * MINUTE,
            utc_offset: 0,
        }
    }

    #[test]
    fn a_day_starts_at_four_in_local_time() {
        let at = |hour: i64, utc_offset| {
            let now = MIDNIGHT + hour * 60 * MINUTE;
            Clock { now, utc_offset }.day()
        };
        let day = at(12, 0);
        assert_eq!(at(4, 0), day);
        assert_eq!(at(27, 0), day);
        assert_eq!(at(3, 0), day - 1);
        assert_eq!(at(28, 0), day + 1);
        // 19:00 UTC is 4:00 in Japan.
        assert_eq!((at(18, 540), at(19, 540)), (day, day + 1));
    }

    #[test]
    fn learns_in_steps_and_then_grows_intervals() {
        use Rating::*;
        let now = clock(0).now;
        let first = NEW.answer(Good, clock(0)).unwrap();
        assert_eq!((first.state, first.step), (State::Learning, 1));
        assert_eq!(first.due_at, now + 10 * MINUTE);
        let again = first.answer(Again, clock(0)).unwrap();
        assert_eq!((again.step, again.due_at), (0, now + MINUTE));
        let hard = again.answer(Hard, clock(0)).unwrap();
        assert_eq!((hard.step, hard.due_at), (0, now + 330_000));

        let mut card = first.answer(Good, clock(0)).unwrap();
        let on_due_day = |card: &CardState| clock(card.due_day - clock(0).day());
        let mut last = 0;
        for _ in 0..4 {
            assert_eq!(card.state, State::Review);
            let interval = card.due_day - card.last_day;
            assert!(interval > last, "{interval} after {last}");
            last = interval;
            card = card.answer(Good, on_due_day(&card)).unwrap();
        }

        let today = on_due_day(&card);
        let next = Rating::ALL.map(|rating| card.answer(rating, today).unwrap());
        assert_eq!((next[0].state, next[0].lapses), (State::Relearning, 1));
        assert_eq!(next[0].due_at, today.now + 10 * MINUTE);
        assert!(next[1].due_day < next[2].due_day && next[2].due_day < next[3].due_day);
        let back = next[0].answer(Good, today).unwrap();
        assert_eq!(back.state, State::Review);
        assert!(back.due_day < next[1].due_day);

        // A clock that was set back does not break the card.
        assert!(card.answer(Good, clock(-100)).is_ok());
    }
}
