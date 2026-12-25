//! Studies an exchange archive without Anki, with a controlled clock.

use std::fs;
use std::path::{Path, PathBuf};

use ankiniki_core::archive::{read_archive_files, Archive, ArchiveFiles};
use ankiniki_core::card_sounds::Sound;
use ankiniki_core::collection::{Clock, Collection, Due, Imported, Rating, State, StudyCard};
use serde_json::Value;
use tempfile::{tempdir, TempDir};

const HOUR: i64 = 60 * 60 * 1000;

/// Noon in UTC, some days after the first.
fn noon(day: i64) -> Clock {
    Clock {
        now: (20_812 + day) * 24 * HOUR + 12 * HOUR,
        utc_offset: 0,
    }
}

fn later(clock: Clock, minutes: i64) -> Clock {
    Clock {
        now: clock.now + minutes * 60_000,
        ..clock
    }
}

fn fixture() -> Archive {
    archive("basic-archive")
}

fn archive(name: &str) -> Archive {
    let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../docs/examples/exchange")
        .join(name)
        .join("expected");
    let manifest = fs::read(dir.join("manifest.json")).unwrap();
    let listed: Value = serde_json::from_slice(&manifest).unwrap();
    let mut files = ArchiveFiles::from([("manifest.json".into(), manifest)]);
    for file in listed["files"].as_array().unwrap() {
        let path = file["path"].as_str().unwrap();
        files.insert(path.into(), fs::read(dir.join(path)).unwrap());
    }
    read_archive_files(&files).unwrap()
}

fn collection() -> (TempDir, PathBuf, Collection) {
    let dir = tempdir().unwrap();
    let path = dir.path().join("collection.db");
    let mut collection = Collection::open(&path).unwrap();
    let imported = collection.import(&fixture()).unwrap();
    assert_eq!((imported.added, imported.updated), (3, 0));
    (dir, path, collection)
}

/// Answers `card` under a new event ID.
fn answer(collection: &mut Collection, card: &StudyCard, rating: Rating, clock: Clock) {
    let event = format!("{}-{}", card.card_id, card.version);
    collection
        .answer(&event, (card.card_id, card.version), rating, 1500, clock)
        .unwrap();
}

fn next(collection: &Collection, deck: &str, clock: Clock) -> Option<StudyCard> {
    collection.next_card(deck, clock).unwrap().0
}

#[test]
fn studies_a_deck_over_several_days() {
    let (_dir, path, mut collection) = collection();
    let decks = collection.decks(noon(0)).unwrap();
    let names: Vec<_> = decks.iter().map(|d| (d.name.as_str(), d.cards)).collect();
    assert_eq!(
        names,
        [
            ("Programming", 4),
            ("Programming::Basics", 1),
            ("Programming::Memory", 2),
            ("Programming::Rust", 1),
            ("Review", 1),
            ("Review::Reversed", 1),
        ]
    );
    // Both cards of the cloze note are in the deck, but only one a day.
    assert_eq!(decks[0].counts.new, 3);

    // The first answer brings the card back in ten minutes, after the others.
    let first = next(&collection, "Programming", noon(0)).unwrap();
    assert_eq!(first.state, State::New);
    assert!(first.html.as_ref().unwrap().question.contains("&lt;T&gt;"));
    assert_eq!(
        first.due[..3],
        [Due::Minutes(1), Due::Minutes(6), Due::Minutes(10)]
    );
    assert!(matches!(first.due[3], Due::Days(days) if days > 1));
    answer(&mut collection, &first, Rating::Good, noon(0));
    let second = next(&collection, "Programming", noon(0)).unwrap();
    assert_ne!(second.card_id, first.card_id);
    let back = next(&collection, "Programming", later(noon(0), 10)).unwrap();
    assert_eq!((back.card_id, back.state), (first.card_id, State::Learning));

    // Its reverse is in another deck and waits for another day.
    assert_eq!(next(&collection, "Review", noon(0)), None);
    assert!(next(&collection, "Review", noon(1)).is_some());

    // After a restart, finish the day.
    drop(collection);
    let mut collection = Collection::open(&path).unwrap();
    let mut clock = later(noon(0), 10);
    let mut answers = 0;
    while let Some(card) = next(&collection, "Programming", clock) {
        answer(&mut collection, &card, Rating::Good, clock);
        clock = later(clock, 1);
        answers += 1;
    }
    // Two answers each for three cards, less the one above.
    assert_eq!(answers, 5);
    let left = collection.next_card("Programming", clock).unwrap().1;
    assert_eq!((left.new, left.learning, left.review), (0, 0, 0));

    // On the next day only the other cloze is new.
    let card = next(&collection, "Programming::Memory", noon(1)).unwrap();
    assert_eq!((card.state, card.ord), (State::New, 1));

    // Later the first card is due, and forgetting it brings it back at once.
    let clock = noon(60);
    let due = collection.next_card("Programming::Basics", clock).unwrap();
    assert_eq!(due.1.review, 1);
    let card = due.0.unwrap();
    assert_eq!((card.card_id, card.state), (first.card_id, State::Review));
    answer(&mut collection, &card, Rating::Again, clock);
    // Nothing else is left, so it is shown a little before its time.
    let again = next(&collection, "Programming::Basics", clock).unwrap();
    assert_eq!(again.state, State::Relearning);
    let early = Clock {
        now: clock.now - HOUR,
        ..clock
    };
    assert_eq!(next(&collection, "Programming::Basics", early), None);
}

#[test]
fn studies_a_lesson_that_was_never_in_anki() {
    let dir = tempdir().unwrap();
    let mut collection = Collection::open(&dir.path().join("collection.db")).unwrap();
    let lesson = archive("lesson-archive");
    assert_eq!(collection.import(&lesson).unwrap().added, 3);
    let card = next(&collection, "English::Speaking", noon(0)).unwrap();
    let html = card.html.as_ref().unwrap();
    assert!(html.question.contains("思わぬ問題にぶつかりました"));
    assert!(!html.question.contains("I ran into"));
    assert!(html.sounds.question.is_empty());
    let [Some(Sound::Speech(speech))] = &html.sounds.answer[..] else {
        panic!("not spoken: {:?}", html.sounds.answer);
    };
    assert_eq!(speech.lang, "en_US");
    assert!(speech.html.contains("I ran into an unexpected problem."));
    answer(&mut collection, &card, Rating::Easy, noon(0));

    // The next day the lesson has one more sentence, and a better answer.
    let mut grown = lesson;
    grown.manifest.created_at = "2026-12-25T12:00:00Z".into();
    let mut note = grown.notes[2].clone();
    note.note_id = 1;
    grown.notes.push(note);
    let mut added = grown.cards[2].clone();
    (added.card_id, added.note_id) = (1, 1);
    grown.cards.push(added);
    grown.notes[0].fields.0["Answer"] = "I hit an unexpected problem.".into();
    let imported = collection.import(&grown).unwrap();
    assert_eq!(
        (imported.added, imported.updated, imported.unchanged),
        (1, 1, 2)
    );
    let left = collection
        .next_card("English::Speaking", noon(1))
        .unwrap()
        .1;
    assert_eq!((left.new, left.review), (3, 0));
    let again = next(&collection, "English::Speaking", noon(60)).unwrap();
    assert_eq!((again.card_id, again.state), (card.card_id, State::Review));
    assert!(again
        .html
        .unwrap()
        .answer
        .contains("I hit an unexpected problem."));
}

#[test]
fn saves_an_answer_once_and_refuses_old_states() {
    let (_dir, path, mut collection) = collection();
    let card = next(&collection, "Programming", noon(0)).unwrap();
    let shown = (card.card_id, card.version);
    for _ in 0..2 {
        let saved = collection.answer("a", shown, Rating::Good, 0, noon(0));
        assert_eq!(saved, Ok(()));
    }
    // Another window still shows the old state.
    let mut other = Collection::open(&path).unwrap();
    let stale = other.answer("b", shown, Rating::Easy, 0, noon(0));
    assert!(stale.unwrap_err().contains("changed since it was shown"));
    let reused = other.answer("a", shown, Rating::Easy, 0, noon(0));
    assert!(reused.unwrap_err().contains("already saved"));

    let db = rusqlite::Connection::open(&path).unwrap();
    let reviews: i64 = db
        .query_row("select count(*) from reviews", [], |row| row.get(0))
        .unwrap();
    assert_eq!(reviews, 1);
}

#[test]
fn a_newer_archive_changes_the_text_and_keeps_the_progress() {
    let (_dir, _path, mut collection) = collection();
    let card = next(&collection, "Programming::Basics", noon(0)).unwrap();
    answer(&mut collection, &card, Rating::Easy, noon(0));
    let same = collection.import(&fixture()).unwrap();
    assert_eq!(same.unchanged, 3);

    let mut newer = fixture();
    newer.manifest.created_at = "2026-12-22T09:00:00.000Z".into();
    newer.notes[0].fields.0["Front"] = "changed".into();
    newer.cards[0].deck_name = "Moved".into();
    // The reverse card no longer exists, and one file has other content.
    newer.cards.remove(1);
    let svg = newer.media.iter_mut().find(|m| m.name == "diagram.svg");
    let svg = svg.unwrap();
    (svg.sha256, svg.path) = ("new".into(), "media/new".into());
    let bytes = b"<svg/>".to_vec();
    newer.media_bytes.insert("media/new".into(), bytes);
    let expected = Imported {
        updated: 2,
        unchanged: 1,
        ..Imported::default()
    };
    assert_eq!(collection.import(&newer).unwrap(), expected);

    assert!(collection
        .decks(noon(1))
        .unwrap()
        .iter()
        .all(|d| d.name != "Review"));
    let moved = next(&collection, "Moved", noon(60)).unwrap();
    assert_eq!((moved.card_id, moved.state), (card.card_id, State::Review));
    assert!(moved.html.unwrap().question.ends_with("changed"));
    let cloze = next(&collection, "Programming::Memory", noon(1)).unwrap();
    let file = collection.file(cloze.card_id, "diagram.svg").unwrap();
    assert_eq!(file.as_deref(), Some(&b"<svg/>"[..]));
    assert_eq!(collection.file(moved.card_id, "diagram.svg"), Ok(None));

    // The older archive changes nothing back.
    let older = collection.import(&fixture()).unwrap();
    assert_eq!(older.older, 3);
}

#[test]
fn limits_new_cards_a_day() {
    let (_dir, _path, mut collection) = collection();
    let mut many = fixture();
    let (note, card) = (many.notes[2].clone(), many.cards[4].clone());
    for n in 0..30 {
        let note_id = 1_800_000_000_000 + n;
        let mut note = note.clone();
        note.note_id = note_id;
        many.notes.push(note);
        let mut card = card.clone();
        (card.card_id, card.note_id, card.deck_name) = (note_id, note_id, "Many".into());
        many.cards.push(card);
    }
    collection.import(&many).unwrap();
    for n in 0..20 {
        let (card, left) = collection.next_card("Many", noon(0)).unwrap();
        assert_eq!(left.new, 20 - n);
        answer(&mut collection, &card.unwrap(), Rating::Easy, noon(0));
    }
    assert_eq!(next(&collection, "Many", noon(0)), None);
    // 3:59 still belongs to the first day, 4:01 does not.
    let night = later(noon(0), 16 * 60 - 1);
    assert_eq!(next(&collection, "Many", night), None);
    let morning = later(noon(0), 16 * 60 + 1);
    assert_eq!(collection.next_card("Many", morning).unwrap().1.new, 10);
}

#[test]
fn a_copy_is_a_collection_and_other_files_are_refused() {
    let (dir, _path, mut collection) = collection();
    let card = next(&collection, "Programming", noon(0)).unwrap();
    answer(&mut collection, &card, Rating::Good, noon(0));
    let copy = dir.path().join("copy.db");
    collection.back_up(&copy).unwrap();
    assert!(collection.back_up(&copy).unwrap_err().contains("exists"));
    let opened = Collection::open(&copy).unwrap();
    assert_eq!(opened.decks(noon(0)), collection.decks(noon(0)));
    assert_eq!(
        opened.next_card("Programming", noon(1)),
        collection.next_card("Programming", noon(1))
    );

    let text = dir.path().join("text.db");
    fs::write(&text, "not a database, but long enough to look at").unwrap();
    assert!(Collection::open(&text).is_err());
    let other = dir.path().join("other.db");
    let db = rusqlite::Connection::open(&other).unwrap();
    db.execute_batch("create table t (a)").unwrap();
    let error = Collection::open(&other).err().unwrap();
    assert!(error.contains("not an Ankiniki collection"), "{error}");
    let newer = rusqlite::Connection::open(&copy).unwrap();
    newer.pragma_update(None, "user_version", 2).unwrap();
    let error = Collection::open(&copy).err().unwrap();
    assert!(error.contains("version 2"), "{error}");
}
