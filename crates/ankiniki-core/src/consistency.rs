use std::collections::{HashMap, HashSet};
use std::hash::Hash;

use crate::archive::{Card, Media, Model, ModelKind, Note};
use crate::media_refs::archive_media_references;

/// Repeated values, once each, in the order they are first repeated.
pub(crate) fn duplicates<T: Eq + Hash + Copy>(values: impl IntoIterator<Item = T>) -> Vec<T> {
    let mut seen = HashSet::new();
    let mut reported = HashSet::new();
    values
        .into_iter()
        .filter(|value| !seen.insert(*value) && reported.insert(*value))
        .collect()
}

/// Cross-file problems; an empty list means the content is consistent.
pub(crate) fn find_issues(
    models: &[Model],
    notes: &[Note],
    cards: &[Card],
    media: &[Media],
) -> Vec<String> {
    let mut issues = Vec::new();
    for name in duplicates(models.iter().map(|m| &m.name)) {
        issues.push(format!("Model \"{name}\" is defined more than once"));
    }
    for id in duplicates(notes.iter().map(|n| n.note_id)) {
        issues.push(format!("Note {id} appears more than once"));
    }
    for id in duplicates(cards.iter().map(|c| c.card_id)) {
        issues.push(format!("Card {id} appears more than once"));
    }
    for name in duplicates(media.iter().map(|m| &m.name)) {
        issues.push(format!("Media \"{name}\" appears more than once"));
    }

    let models_by_name: HashMap<_, _> = models.iter().map(|m| (&m.name, m)).collect();
    let notes_by_id: HashMap<_, _> = notes.iter().map(|n| (n.note_id, n)).collect();
    let card_note_ids: HashSet<_> = cards.iter().map(|c| c.note_id).collect();

    for note in notes {
        let id = note.note_id;
        let Some(model) = models_by_name.get(&note.model_name) else {
            issues.push(format!(
                "Note {id} uses undefined model \"{}\"",
                note.model_name
            ));
            continue;
        };
        let missing: Vec<_> = model
            .fields
            .iter()
            .filter(|field| !note.fields.0.contains_key(*field))
            .map(String::as_str)
            .collect();
        let extra: Vec<_> = note
            .fields
            .0
            .keys()
            .filter(|field| !model.fields.contains(field))
            .map(String::as_str)
            .collect();
        let details: Vec<_> = [("missing", missing), ("extra", extra)]
            .into_iter()
            .filter(|(_, names)| !names.is_empty())
            .map(|(label, names)| format!("{label}: {}", names.join(", ")))
            .collect();
        if !details.is_empty() {
            issues.push(format!(
                "Note {id} fields do not match model \"{}\"; {}",
                model.name,
                details.join("; ")
            ));
        }
        if !card_note_ids.contains(&id) {
            issues.push(format!("Note {id} has no cards"));
        }
    }

    for card in cards {
        let Some(note) = notes_by_id.get(&card.note_id) else {
            issues.push(format!(
                "Card {} refers to missing note {}",
                card.card_id, card.note_id
            ));
            continue;
        };
        if let Some(model) = models_by_name.get(&note.model_name) {
            let templates = model.templates.len();
            if model.kind == ModelKind::Standard && card.ord >= templates as u64 {
                issues.push(format!(
                    "Card {} uses template {}, but model \"{}\" has {templates}",
                    card.card_id, card.ord, model.name
                ));
            }
        }
    }

    let used_models: HashSet<_> = notes.iter().map(|n| &n.model_name).collect();
    for model in models.iter().filter(|m| !used_models.contains(&m.name)) {
        issues.push(format!("Model \"{}\" is not used by any note", model.name));
    }

    let referenced = archive_media_references(models, notes);
    let included: HashSet<_> = media.iter().map(|m| &m.name).collect();
    for name in referenced.iter().filter(|name| !included.contains(name)) {
        issues.push(format!("Referenced media \"{name}\" is not included"));
    }
    let referenced: HashSet<_> = referenced.iter().collect();
    for entry in media.iter().filter(|m| !referenced.contains(&m.name)) {
        issues.push(format!("Media \"{}\" is not referenced", entry.name));
    }
    issues
}
