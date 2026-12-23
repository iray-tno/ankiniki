//! Finding existing notes and editing their raw fields and tags.

use std::collections::BTreeSet;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use super::study::deck_search;
use super::{AnkiClient, AnkiError, DEFAULT_TIMEOUT, READ_TIMEOUT};

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct NoteField {
    pub name: String,
    /// The HTML Anki stores, unchanged.
    pub value: String,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Note {
    pub note_id: i64,
    pub model_name: String,
    /// In the order of the note type.
    pub fields: Vec<NoteField>,
    pub tags: Vec<String>,
    pub cards: usize,
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct NotePage {
    /// Newest first.
    pub notes: Vec<Note>,
    /// Matching notes before paging.
    pub total: usize,
}

/// A change to one field, with the text it was based on.
#[derive(Debug, Clone, Deserialize)]
pub struct FieldEdit {
    pub name: String,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct TagsEdit {
    pub before: Vec<String>,
    pub after: Vec<String>,
}

/// Only what changed; everything else in the note stays as it is.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteEdit {
    #[serde(default)]
    pub fields: Vec<FieldEdit>,
    pub tags: Option<TagsEdit>,
}

#[derive(Deserialize)]
struct FieldInfo {
    value: String,
    order: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct NoteInfo {
    note_id: i64,
    model_name: String,
    tags: Vec<String>,
    fields: IndexMap<String, FieldInfo>,
    cards: Vec<i64>,
}

impl From<NoteInfo> for Note {
    fn from(info: NoteInfo) -> Self {
        let mut fields: Vec<_> = info.fields.into_iter().collect();
        fields.sort_by_key(|(_, field)| field.order);
        Note {
            note_id: info.note_id,
            model_name: info.model_name,
            fields: fields
                .into_iter()
                .map(|(name, field)| NoteField {
                    name,
                    value: field.value,
                })
                .collect(),
            tags: info.tags,
            cards: info.cards.len(),
        }
    }
}

/// Anki sorts tags and drops repeats, so only the set is compared.
fn same_tags(a: &[String], b: &[String]) -> bool {
    a.iter().collect::<BTreeSet<_>>() == b.iter().collect()
}

impl Note {
    fn field(&self, name: &str) -> Option<&str> {
        let field = self.fields.iter().find(|field| field.name == name);
        field.map(|field| field.value.as_str())
    }

    /// Names what differs from the state an edit was based on.
    fn changed_since(&self, edit: &NoteEdit) -> Vec<String> {
        let mut changed: Vec<_> = edit
            .fields
            .iter()
            .filter(|field| self.field(&field.name) != Some(&field.before))
            .map(|field| field.name.clone())
            .collect();
        if let Some(tags) = &edit.tags {
            if !same_tags(&self.tags, &tags.before) {
                changed.push("tags".into());
            }
        }
        changed
    }
}

impl AnkiClient {
    /// Notes matching an Anki search, optionally only those with cards in a
    /// deck or its subdecks. `limit` is 1-100.
    pub async fn search_notes(
        &self,
        deck: Option<&str>,
        query: &str,
        offset: usize,
        limit: usize,
    ) -> Result<NotePage, AnkiError> {
        if !(1..=100).contains(&limit) {
            return Err(AnkiError::Validation(
                "limit must be between 1 and 100".into(),
            ));
        }
        let query = query.trim();
        let search = match deck.map(deck_search) {
            // Parentheses keep the deck on both sides of an "or".
            Some(deck) if !query.is_empty() => format!("{deck} ({query})"),
            Some(deck) => deck,
            None => query.to_string(),
        };
        let mut ids: Vec<i64> = self
            .request("findNotes", json!({ "query": search }), READ_TIMEOUT)
            .await?;
        let total = ids.len();
        // IDs are creation times.
        ids.sort_unstable_by(|a, b| b.cmp(a));
        let page: Vec<_> = ids.into_iter().skip(offset).take(limit).collect();
        let notes = if page.is_empty() {
            Vec::new()
        } else {
            self.notes(&page).await?
        };
        Ok(NotePage { notes, total })
    }

    /// Leaves out notes that do not exist.
    async fn notes(&self, ids: &[i64]) -> Result<Vec<Note>, AnkiError> {
        let answers: Vec<Value> = self
            .request("notesInfo", json!({ "notes": ids }), READ_TIMEOUT)
            .await?;
        answers
            .into_iter()
            .filter(|answer| answer.get("noteId").is_some())
            .map(|answer| serde_json::from_value::<NoteInfo>(answer).map(Note::from))
            .collect::<Result<_, _>>()
            .map_err(|e| AnkiError::InvalidResponse(e.to_string()))
    }

    async fn note(&self, id: i64) -> Result<Note, AnkiError> {
        let note = self.notes(&[id]).await?.pop();
        note.ok_or_else(|| AnkiError::Validation("This note no longer exists in Anki".into()))
    }

    /// Writes an edit and returns the note as Anki stored it. Nothing is written
    /// when the edited parts are not what the edit was based on.
    pub async fn edit_note(&self, id: i64, edit: &NoteEdit) -> Result<Note, AnkiError> {
        if edit.fields.is_empty() && edit.tags.is_none() {
            return Err(AnkiError::Validation("Nothing was changed".into()));
        }
        let current = self.note(id).await?;
        let changed = current.changed_since(edit);
        if !changed.is_empty() {
            return Err(AnkiError::Validation(format!(
                "This note changed in Anki after it was loaded ({}). Nothing was written.",
                changed.join(", ")
            )));
        }
        let first = current.fields.first().map(|field| &field.name);
        if edit
            .fields
            .iter()
            .any(|field| Some(&field.name) == first && field.after.trim().is_empty())
        {
            return Err(AnkiError::Validation(
                "The first field cannot be empty".into(),
            ));
        }

        let mut note = json!({ "id": id });
        if !edit.fields.is_empty() {
            let fields: Map<_, _> = edit
                .fields
                .iter()
                .map(|field| (field.name.clone(), json!(field.after)))
                .collect();
            note["fields"] = fields.into();
        }
        if let Some(tags) = &edit.tags {
            note["tags"] = json!(tags.after);
        }
        self.request::<Value>("updateNote", json!({ "note": note }), DEFAULT_TIMEOUT)
            .await?;

        // Some AnkiConnect versions report success although an editor that is
        // open in Anki keeps the old text.
        let stored = self.note(id).await?;
        let kept: Vec<_> = edit
            .fields
            .iter()
            .filter(|field| {
                field.before != field.after && stored.field(&field.name) == Some(&field.before)
            })
            .map(|field| field.name.as_str())
            .collect();
        if !kept.is_empty() {
            return Err(AnkiError::Validation(format!(
                "Anki did not store the new text of {}. Close the note in Anki's browser and editor, then try again.",
                kept.join(", ")
            )));
        }
        Ok(stored)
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

    fn info(id: i64, front: &str) -> Value {
        json!({
            "noteId": id,
            "modelName": "Basic",
            "tags": ["a", "b"],
            // Deliberately not in note type order.
            "fields": {
                "Back": { "value": "<b>A</b>", "order": 1 },
                "Front": { "value": front, "order": 0 },
            },
            "cards": [id * 10],
        })
    }

    fn edit(before: &str, after: &str) -> NoteEdit {
        NoteEdit {
            fields: vec![FieldEdit {
                name: "Front".into(),
                before: before.into(),
                after: after.into(),
            }],
            tags: None,
        }
    }

    fn tags(tags: &[&str]) -> Vec<String> {
        tags.iter().map(|tag| tag.to_string()).collect()
    }

    #[tokio::test]
    async fn pages_through_matches_newest_first() {
        let mut server = Server::new_async().await;
        let query = json!({ "query": r#"deck:"a\_b" (x or y)"# });
        mock(&mut server, "findNotes", query, json!([1, 3, 2, 4])).await;
        // Note 2 was deleted between the two requests.
        let page = json!({ "notes": [3, 2] });
        mock(&mut server, "notesInfo", page, json!([info(3, "Q"), {}])).await;
        let client = AnkiClient::new(server.url());

        let found = client.search_notes(Some("a_b"), " x or y ", 1, 2).await;
        let found = found.unwrap();
        assert_eq!(found.total, 4);
        assert_eq!(found.notes.len(), 1);
        let note = &found.notes[0];
        assert_eq!((note.note_id, note.cards), (3, 1));
        let names: Vec<_> = note.fields.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["Front", "Back"]);
        assert_eq!(note.fields[1].value, "<b>A</b>");
    }

    #[tokio::test]
    async fn searches_everything_or_a_whole_deck() {
        let mut server = Server::new_async().await;
        let everything = mock(&mut server, "findNotes", json!({ "query": "" }), json!([])).await;
        let deck = json!({ "query": "deck:\"Rust\"" });
        let deck = mock(&mut server, "findNotes", deck, json!([])).await;
        let client = AnkiClient::new(server.url());

        let empty = NotePage {
            notes: vec![],
            total: 0,
        };
        assert_eq!(client.search_notes(None, " ", 0, 50).await.unwrap(), empty);
        assert_eq!(
            client.search_notes(Some("Rust"), "", 0, 50).await.unwrap(),
            empty
        );
        everything.assert_async().await;
        deck.assert_async().await;
        assert!(client.search_notes(None, "", 0, 0).await.is_err());
    }

    #[tokio::test]
    async fn writes_nothing_when_the_edit_does_not_fit() {
        let mut server = Server::new_async().await;
        mock(
            &mut server,
            "notesInfo",
            json!({ "notes": [1] }),
            json!([info(1, "Q")]),
        )
        .await;
        mock(
            &mut server,
            "notesInfo",
            json!({ "notes": [2] }),
            json!([{}]),
        )
        .await;
        let update = mock(&mut server, "updateNote", json!({}), json!(null))
            .await
            .expect(0);
        let client = AnkiClient::new(server.url());

        let moved_tags = NoteEdit {
            tags: Some(TagsEdit {
                before: tags(&["a"]),
                after: tags(&["c"]),
            }),
            ..NoteEdit::default()
        };
        let mut unknown = edit("Q", "R");
        unknown.fields[0].name = "Extra".into();
        for (id, edit, reason) in [
            (1, edit("older", "R"), "after it was loaded (Front)"),
            (1, moved_tags, "after it was loaded (tags)"),
            (1, unknown, "after it was loaded (Extra)"),
            (1, edit("Q", " \n"), "cannot be empty"),
            (1, NoteEdit::default(), "Nothing was changed"),
            (2, edit("Q", "R"), "no longer exists"),
        ] {
            let error = client.edit_note(id, &edit).await.unwrap_err().to_string();
            assert!(error.contains(reason), "{error}");
        }
        update.assert_async().await;
    }

    #[tokio::test]
    async fn reports_text_anki_did_not_keep() {
        let mut server = Server::new_async().await;
        mock(&mut server, "notesInfo", json!({}), json!([info(1, "Q")])).await;
        mock(&mut server, "updateNote", json!({}), json!(null)).await;
        let client = AnkiClient::new(server.url());

        let error = client.edit_note(1, &edit("Q", "R")).await.unwrap_err();
        assert!(error.to_string().contains("did not store"), "{error}");
    }
}
