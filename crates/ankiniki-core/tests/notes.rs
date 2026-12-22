use ankiniki_core::{parse_note_records, serialize_note_records};
use serde_json::{json, Value};

const FIXTURE: &str = include_str!("../../../docs/examples/json/anki-notes.json");

fn fixture() -> Value {
    serde_json::from_str(FIXTURE).unwrap()
}

fn issues(value: Value) -> Vec<String> {
    parse_note_records(&value.to_string()).unwrap_err().issues
}

#[test]
fn preserves_fields_html_whitespace_cloze_empty_values_and_tags() {
    let records = parse_note_records(FIXTURE).unwrap();
    assert_eq!(records.len(), 3);
    assert_eq!(records[0].note_id, Some(1700000000001));
    assert_eq!(records[0].deck_name, "Programming::Basics");
    assert_eq!(records[0].tags, ["code", "日本語"]);
    assert_eq!(
        records[0].fields.0["Front"],
        "  <p>What does &lt;T&gt; mean?</p>\n"
    );
    assert_eq!(records[1].fields.0["Back Extra"], "");
    assert_eq!(records[2].model_name, "日本語ノート");
    assert_eq!(
        records[2].fields.0.keys().collect::<Vec<_>>(),
        ["Question", "Code", "Explanation", "Source"]
    );
}

#[test]
fn round_trips_without_changing_any_value() {
    let records = parse_note_records(FIXTURE).unwrap();
    let text = serialize_note_records(&records);
    assert_eq!(serde_json::from_str::<Value>(&text).unwrap(), fixture());
    assert_eq!(parse_note_records(&text).unwrap(), records);
}

#[test]
fn note_id_and_tags_are_optional() {
    let mut value = fixture();
    let record = value[0].as_object_mut().unwrap();
    record.shift_remove("noteId");
    record.shift_remove("tags");
    let records = parse_note_records(&value.to_string()).unwrap();
    assert_eq!(records[0].note_id, None);
    assert!(records[0].tags.is_empty());
    assert!(!serialize_note_records(&records[..1]).contains("noteId"));
}

#[test]
fn rejects_unsupported_data_instead_of_dropping_it() {
    let mut value = fixture();
    value[0]["scheduling"] = json!({ "due": 123 });
    assert_eq!(issues(value), ["0: Unrecognized key \"scheduling\""]);
}

#[test]
fn reports_every_problem_with_its_path() {
    let mut value = fixture();
    value[0]["deckName"] = json!("");
    value[1]["tags"] = json!(["ok", 1]);
    value[2]["noteId"] = Value::Null;
    value[2].as_object_mut().unwrap().shift_remove("modelName");
    let issues = issues(value);
    assert_eq!(issues.len(), 4, "{issues:?}");
    assert!(issues[0].starts_with("0.deckName: "));
    assert!(issues[1].starts_with("1.tags.1: "));
    assert!(issues[2].starts_with("2.noteId: "));
    assert!(issues[3].starts_with("2.modelName: "));
}

#[test]
fn rejects_malformed_fields() {
    for fields in [
        json!({}),
        json!({ "Front": 123 }),
        json!({ "": "value" }),
        json!([]),
        Value::Null,
    ] {
        let mut value = fixture();
        value[0]["fields"] = fields.clone();
        assert!(issues(value)[0].starts_with("0.fields: "), "{fields}");
    }
}

#[test]
fn rejects_other_structures() {
    for text in ["null", "{}", "[null]", r#"{"cards":[]}"#, "[", ""] {
        assert!(parse_note_records(text).is_err(), "{text}");
    }
}
