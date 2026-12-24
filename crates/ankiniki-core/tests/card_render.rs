//! Renders cards as Anki's engine did (`docs/examples/exchange/card-rendering`).

use ankiniki_core::archive::Model;
use ankiniki_core::card_render::{render_card, CardSource};
use ankiniki_core::card_sounds::Sound;
use indexmap::IndexMap;
use regex::Regex;
use serde_json::{json, Value};

const CASES: &str = include_str!("../../../docs/examples/exchange/card-rendering/cases.json");

/// Speech is compared without its text, which stays HTML here.
fn audio(sounds: &[Option<Sound>]) -> Value {
    let audio = sounds.iter().map(|sound| match sound {
        Some(Sound::File(name)) => json!(name),
        Some(Sound::Speech(s)) => json!([s.lang, format!("{:.1}", s.speed), s.voices]),
        None => Value::Null,
    });
    audio.collect()
}

fn expected_audio(audio: &Value) -> Value {
    let audio = audio.as_array().unwrap().iter().map(|sound| match sound {
        Value::String(_) => sound.clone(),
        _ => json!([
            sound["lang"],
            format!("{:.1}", sound["speed"].as_f64().unwrap()),
            sound["voices"]
        ]),
    });
    audio.collect()
}

#[test]
fn renders_cards_as_anki_does() {
    let hint_id = Regex::new("hint[0-9a-f]{16}").unwrap();
    let same_ids = |html: &str| hint_id.replace_all(html, "hintID").into_owned();
    let data: Value = serde_json::from_str(CASES).unwrap();
    for case in data["cases"].as_array().unwrap() {
        let fields: IndexMap<String, String> =
            serde_json::from_value(case["fields"].clone()).unwrap();
        let tags: Vec<String> = serde_json::from_value(case["tags"].clone()).unwrap();
        let model: Model = serde_json::from_value(json!({
            "name": case["model"],
            "kind": case["kind"],
            "fields": fields.keys().collect::<Vec<_>>(),
            "templates": [{ "name": data["template"], "front": case["front"], "back": case["back"] }],
            "css": case["css"],
        }))
        .unwrap();
        for card in case["cards"].as_array().unwrap() {
            let rendered = render_card(&CardSource {
                model: &model,
                fields: &fields,
                tags: &tags,
                deck_name: data["deck"].as_str().unwrap(),
                ord: card["ord"].as_u64().unwrap(),
            })
            .unwrap();
            let name = format!("{} {}", case["name"], card["ord"]);
            for (found, expected) in [
                (&rendered.question, &card["question"]),
                (&rendered.answer, &card["answer"]),
            ] {
                assert_eq!(
                    same_ids(found),
                    same_ids(expected.as_str().unwrap()),
                    "{name}"
                );
            }
            let sounds = &rendered.sounds;
            assert_eq!(
                audio(&sounds.question),
                expected_audio(&card["questionAudio"]),
                "{name}"
            );
            assert_eq!(
                audio(&sounds.answer),
                expected_audio(&card["answerAudio"]),
                "{name}"
            );
        }
    }
}

#[test]
fn refuses_what_anki_refuses() {
    let model = |front: &str| -> Model {
        serde_json::from_value(json!({
            "name": "M", "kind": "standard", "fields": ["Front"], "css": "",
            "templates": [{ "name": "Card 1", "front": front, "back": "" }],
        }))
        .unwrap()
    };
    let fields = IndexMap::from([("Front".to_owned(), "f".to_owned())]);
    for (front, ord) in [
        ("{{Nope}}", 0),
        ("{{#Front}}x", 0),
        ("x{{/Front}}", 0),
        ("{{Front", 0),
        ("{{Front}}", 1),
    ] {
        let card = CardSource {
            model: &model(front),
            fields: &fields,
            tags: &[],
            deck_name: "D",
            ord,
        };
        assert_eq!(render_card(&card), None, "{front} {ord}");
    }
}
