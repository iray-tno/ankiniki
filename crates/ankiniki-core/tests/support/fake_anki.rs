//! A stateful AnkiConnect over HTTP. Also included by the desktop's tests.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex};

use ankiniki_core::anki_connect::{APPLY_ACTIONS, UPDATE_ACTIONS};
use mockito::{Server, ServerGuard};
use serde_json::{json, Map, Value};

/// Note and card IDs are positions counted from 1.
fn index(id: &Value) -> usize {
    id.as_u64().unwrap() as usize - 1
}

/// Models, decks, media, notes and cards, with one card per template or
/// cloze number and first-field duplicate checks.
#[derive(Default)]
pub struct FakeAnki {
    pub models: Vec<Value>,
    pub decks: Vec<String>,
    pub media: BTreeMap<String, String>,
    pub notes: Vec<Value>,
    /// (note index, ord, deck)
    pub cards: Vec<(usize, u64, String)>,
    pub writes: Vec<String>,
    pub unsupported: Option<&'static str>,
    /// An action to refuse, and how many calls to allow before that.
    pub refuse: Option<(&'static str, usize)>,
    /// Report success for new field text without storing it, as an open editor
    /// in Anki can cause.
    pub keep_old_text: bool,
    /// Cards in filtered decks.
    pub borrowed: Vec<u64>,
    /// Notes that importing a package adds.
    pub package: Vec<Value>,
    /// Report packages as written without a file, as Anki on another computer.
    pub writes_packages_elsewhere: bool,
}

impl FakeAnki {
    fn is_duplicate(&self, note: &Value) -> bool {
        let model = self
            .models
            .iter()
            .find(|m| m["name"] == note["modelName"])
            .unwrap();
        let first = model["flds"][0]["name"].as_str().unwrap();
        self.notes.iter().any(|n| {
            n["modelName"] == note["modelName"] && n["fields"][first] == note["fields"][first]
        })
    }

    fn note_info(&self, id: &Value) -> Value {
        let Some(note) = self.notes.get(index(id)) else {
            return json!({});
        };
        let fields = note["fields"].as_object().unwrap().iter().enumerate();
        let fields: Map<_, _> = fields
            .map(|(order, (name, value))| (name.clone(), json!({ "value": value, "order": order })))
            .collect();
        let cards = (0..self.cards.len()).filter(|card| self.cards[*card].0 == index(id));
        json!({
            "noteId": id,
            "modelName": note["modelName"],
            "tags": note["tags"],
            "mod": note["mod"].as_i64().unwrap_or(0),
            "fields": fields,
            "cards": cards.map(|card| card + 1).collect::<Vec<_>>(),
        })
    }

    fn handle(&mut self, action: &str, params: &Value) -> Result<Value, String> {
        let writes = APPLY_ACTIONS.contains(&action) && !action.ends_with("Info");
        if writes || UPDATE_ACTIONS.contains(&action) {
            if let Some((refused, left)) = &mut self.refuse {
                if *refused == action {
                    if *left == 0 {
                        return Err("collection is not available".into());
                    }
                    *left -= 1;
                }
            }
            self.writes.push(action.into());
        }
        let text = |key: &str| params[key].as_str().unwrap().to_string();
        Ok(match action {
            "apiReflect" => {
                let mut actions = params["actions"].as_array().unwrap().clone();
                actions.retain(|a| a.as_str() != self.unsupported);
                json!({ "scopes": ["actions"], "actions": actions })
            }
            "deckNames" => json!(self.decks),
            "deckNamesAndIds" => {
                let decks = self.decks.iter().zip(1..);
                decks.map(|(name, id)| (name.clone(), json!(id))).collect()
            }
            "modelNames" => self.models.iter().map(|m| m["name"].clone()).collect(),
            "findModelsByName" => {
                let names = params["modelNames"].as_array().unwrap();
                let found = self.models.iter().filter(|m| names.contains(&m["name"]));
                found.cloned().collect()
            }
            "retrieveMediaFile" => match self.media.get(&text("filename")) {
                Some(data) => json!(data),
                None => json!(false),
            },
            "canAddNotes" => {
                let notes = params["notes"].as_array().unwrap();
                // AnkiConnect also refuses a deck that does not exist.
                let known = |n: &Value| self.decks.iter().any(|d| n["deckName"] == **d);
                notes
                    .iter()
                    .map(|n| known(n) && !self.is_duplicate(n))
                    .collect()
            }
            "createModel" => {
                let fields = params["inOrderFields"].as_array().unwrap();
                let templates = params["cardTemplates"].as_array().unwrap();
                self.models.push(json!({
                    "name": params["modelName"],
                    "type": i32::from(params["isCloze"] == true),
                    "css": params["css"],
                    "flds": fields.iter().enumerate()
                        .map(|(ord, name)| json!({ "name": name, "ord": ord }))
                        .collect::<Vec<_>>(),
                    "tmpls": templates.iter().enumerate()
                        .map(|(ord, t)| json!({
                            "name": t["Name"], "ord": ord, "qfmt": t["Front"], "afmt": t["Back"]
                        }))
                        .collect::<Vec<_>>(),
                }));
                json!({})
            }
            "createDeck" => {
                self.decks.push(text("deck"));
                json!(1)
            }
            "storeMediaFile" => {
                assert_eq!(params["deleteExisting"], false);
                let mut name = text("filename");
                if self.media.contains_key(&name) {
                    name += "-1";
                }
                self.media.insert(name.clone(), text("data"));
                json!(name)
            }
            "addNote" => {
                let note = &params["note"];
                if self.is_duplicate(note) {
                    return Err("cannot create note because it is a duplicate".into());
                }
                let model = self.models.iter().find(|m| m["name"] == note["modelName"]);
                let model = model.unwrap();
                let fields = note["fields"].to_string();
                let ords: Vec<u64> = if model["type"] == 1 {
                    (0..9)
                        .filter(|ord| fields.contains(&format!("{{{{c{}::", ord + 1)))
                        .collect()
                } else {
                    (0..model["tmpls"].as_array().unwrap().len() as u64).collect()
                };
                let index = self.notes.len();
                for ord in ords {
                    let deck = note["deckName"].as_str().unwrap().to_string();
                    self.cards.push((index, ord, deck));
                }
                self.notes.push(note.clone());
                json!(index + 1)
            }
            "version" => json!(6),
            "findCards" => {
                let query = text("query");
                if query.ends_with(" (deck:filtered)") {
                    return Ok(json!(self.borrowed));
                }
                if let Some(notes) = query.strip_prefix("nid:") {
                    let notes: Vec<usize> = notes.split(',').map(|n| n.parse().unwrap()).collect();
                    return Ok((0..self.cards.len())
                        .filter(|card| notes.contains(&(self.cards[*card].0 + 1)))
                        .map(|card| card + 1)
                        .collect());
                }
                let deck = query
                    .strip_prefix("deck:\"")
                    .unwrap()
                    .strip_suffix('"')
                    .unwrap();
                let inside = |name: &str| name == deck || name.starts_with(&format!("{deck}::"));
                (0..self.cards.len())
                    .filter(|card| inside(&self.cards[*card].2))
                    .map(|card| card + 1)
                    .collect()
            }
            "findNotes" => {
                let query = text("query");
                let name = query.strip_prefix("\"note:").unwrap();
                let mut escaped = name.strip_suffix('"').unwrap().chars();
                let mut name = String::new();
                while let Some(c) = escaped.next() {
                    assert!(!"\"*_:".contains(c), "{query}");
                    name.push(if c == '\\' {
                        escaped.next().unwrap()
                    } else {
                        c
                    });
                }
                (0..self.notes.len())
                    .filter(|note| self.notes[*note]["modelName"] == name)
                    .map(|note| note + 1)
                    .collect()
            }
            "updateNoteFields" => {
                let edit = &params["note"];
                if !self.keep_old_text {
                    let note = &mut self.notes[index(&edit["id"])];
                    for (name, value) in edit["fields"].as_object().unwrap() {
                        note["fields"][name] = value.clone();
                    }
                }
                Value::Null
            }
            "addTags" => {
                for id in params["notes"].as_array().unwrap() {
                    let tags = self.notes[index(id)]["tags"].as_array_mut().unwrap();
                    tags.extend(params["tags"].as_str().unwrap().split(' ').map(Value::from));
                }
                Value::Null
            }
            "notesInfo" => {
                let ids = params["notes"].as_array().unwrap();
                ids.iter().map(|id| self.note_info(id)).collect()
            }
            "updateNote" => {
                let edit = &params["note"];
                let note = &mut self.notes[index(&edit["id"])];
                let fields = edit["fields"].as_object().into_iter().flatten();
                for (name, value) in fields.filter(|_| !self.keep_old_text) {
                    note["fields"][name] = value.clone();
                }
                if edit["tags"].is_array() {
                    note["tags"] = edit["tags"].clone();
                }
                Value::Null
            }
            "cardsInfo" => {
                let ids = params["cards"].as_array().unwrap();
                ids.iter()
                    .map(|id| {
                        let (note, ord, deck) = &self.cards[index(id)];
                        json!({ "cardId": id, "note": note + 1, "ord": ord, "deckName": deck })
                    })
                    .collect()
            }
            "exportPackage" => {
                assert_eq!(params["includeSched"], true);
                let exists = self.decks.contains(&text("deck"));
                if exists && !self.writes_packages_elsewhere {
                    std::fs::write(text("path"), "apkg").unwrap();
                }
                json!(exists)
            }
            "importPackage" | "guiImportFile" => {
                self.writes.push(format!("{action} {}", text("path")));
                if action == "importPackage" {
                    self.notes.append(&mut self.package);
                }
                json!(true)
            }
            "changeDeck" => {
                for id in params["cards"].as_array().unwrap() {
                    self.cards[index(id)].2 = text("deck");
                }
                Value::Null
            }
            other => return Err(format!("unsupported action {other}")),
        })
    }
}

pub type Shared = Arc<Mutex<FakeAnki>>;

pub async fn fake_anki() -> (ServerGuard, Shared) {
    let anki = Shared::default();
    anki.lock().unwrap().decks.push("Default".into());
    let mut server = Server::new_async().await;
    let shared = anki.clone();
    server
        .mock("POST", "/")
        .with_body_from_request(move |request| {
            let body: Value = serde_json::from_slice(request.body().unwrap()).unwrap();
            let action = body["action"].as_str().unwrap();
            let answer = shared.lock().unwrap().handle(action, &body["params"]);
            let answer = match answer {
                Ok(result) => json!({ "result": result, "error": null }),
                Err(error) => json!({ "result": null, "error": error }),
            };
            answer.to_string().into_bytes()
        })
        .create_async()
        .await;
    (server, anki)
}
