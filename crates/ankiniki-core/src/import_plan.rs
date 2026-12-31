//! Works out what importing a verified archive into an Anki collection would
//! do. The caller reads the collection; nothing here talks to Anki or writes.
//!
//! 1. Read what [`TargetState`] describes.
//! 2. Ask Anki whether it would accept the notes from [`notes_to_check`]
//!    (AnkiConnect `canAddNotes`).
//! 3. Pass the answers to [`plan_import`].

use std::collections::{BTreeMap, HashMap, HashSet};

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};

use crate::archive::{Archive, Card, Model, ModelKind};
use crate::{js, ExchangeError, RawFields};

/// A note type as AnkiConnect `findModelsByName` returns it. Other keys are
/// ignored.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct ModelDefinition {
    pub name: String,
    /// 1 is cloze; anything else is a standard type.
    #[serde(rename = "type")]
    pub kind: i64,
    pub flds: Vec<FieldDefinition>,
    pub tmpls: Vec<TemplateDefinition>,
    pub css: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct FieldDefinition {
    pub name: String,
    pub ord: i64,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct TemplateDefinition {
    pub name: String,
    pub ord: i64,
    pub qfmt: String,
    pub afmt: String,
}

/// What the caller read from the collection.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct TargetState {
    /// Existing note types that share a name with an archive model. A model
    /// left out counts as absent.
    pub models: Vec<ModelDefinition>,
    /// Every archive media name → lowercase SHA-256 of the collection's file
    /// with that name, or `None` when there is no such file.
    pub media_sha256: IndexMap<String, Option<String>>,
    pub decks: Vec<String>,
    /// The deck with ID 1, which every collection has under some name.
    pub default_deck: String,
}

/// A note to pass to AnkiConnect `canAddNotes`, serialized in its format.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteToCheck<'a> {
    #[serde(skip)]
    pub note_id: u64,
    pub deck_name: &'a str,
    pub model_name: &'a str,
    pub fields: &'a RawFields,
    pub tags: &'a [String],
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(tag = "action", rename_all = "kebab-case")]
pub enum ModelPlan {
    Create {
        name: String,
    },
    Match {
        name: String,
    },
    Conflict {
        name: String,
        differences: Vec<String>,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MediaAction {
    Store,
    SkipIdentical,
    Conflict,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct MediaPlan {
    pub name: String,
    pub action: MediaAction,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum DeckAction {
    Create,
    Exists,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct DeckPlan {
    pub name: String,
    pub action: DeckAction,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CardMove {
    pub ord: u64,
    pub deck_name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum BlockReason {
    ModelConflict,
    DuplicateOrEmpty,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(
    tag = "action",
    rename_all = "kebab-case",
    rename_all_fields = "camelCase"
)]
pub enum NotePlan {
    Create {
        note_id: u64,
        /// Deck the note is added to (its first card's deck).
        deck_name: String,
        /// Cards to move afterwards.
        moves: Vec<CardMove>,
    },
    Blocked {
        note_id: u64,
        reason: BlockReason,
    },
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanSummary {
    pub models_to_create: usize,
    pub model_conflicts: usize,
    pub media_to_store: usize,
    pub media_identical: usize,
    pub media_conflicts: usize,
    pub decks_to_create: usize,
    pub notes_to_create: usize,
    pub card_moves: usize,
    pub notes_blocked: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPlan {
    pub models: Vec<ModelPlan>,
    pub media: Vec<MediaPlan>,
    pub decks: Vec<DeckPlan>,
    pub notes: Vec<NotePlan>,
    pub summary: PlanSummary,
    /// True when applying the plan would not stop on a conflict or blocked note.
    pub can_apply: bool,
}

fn names<'a>(names: impl Iterator<Item = &'a String>) -> String {
    let names: Vec<_> = names.map(String::as_str).collect();
    format!("[{}]", names.join(", "))
}

fn differences(wanted: &Model, existing: &ModelDefinition) -> Vec<String> {
    let mut found = Vec::new();
    let label = |kind| match kind {
        ModelKind::Cloze => "cloze",
        ModelKind::Standard => "standard",
    };
    let kind = if existing.kind == 1 {
        ModelKind::Cloze
    } else {
        ModelKind::Standard
    };
    if kind != wanted.kind {
        found.push(format!(
            "type is {}, archive has {}",
            label(kind),
            label(wanted.kind)
        ));
    }

    let mut fields: Vec<_> = existing.flds.iter().collect();
    fields.sort_by_key(|field| field.ord);
    if !fields.iter().map(|f| &f.name).eq(&wanted.fields) {
        found.push(format!(
            "fields are {}, archive has {}",
            names(fields.iter().map(|f| &f.name)),
            names(wanted.fields.iter())
        ));
    }

    let mut templates: Vec<_> = existing.tmpls.iter().collect();
    templates.sort_by_key(|template| template.ord);
    let same_names = templates
        .iter()
        .map(|t| &t.name)
        .eq(wanted.templates.iter().map(|t| &t.name));
    if same_names {
        for (template, wanted) in templates.iter().zip(&wanted.templates) {
            if template.qfmt != wanted.front {
                found.push(format!("template \"{}\" front differs", template.name));
            }
            if template.afmt != wanted.back {
                found.push(format!("template \"{}\" back differs", template.name));
            }
        }
    } else {
        found.push(format!(
            "templates are {}, archive has {}",
            names(templates.iter().map(|t| &t.name)),
            names(wanted.templates.iter().map(|t| &t.name))
        ));
    }

    if existing.css != wanted.css {
        found.push("CSS differs".into());
    }
    found
}

fn plan_models(archive: &Archive, target: &TargetState) -> Vec<ModelPlan> {
    archive
        .models
        .iter()
        .map(|model| {
            let name = model.name.clone();
            match target.models.iter().find(|m| m.name == model.name) {
                None => ModelPlan::Create { name },
                Some(existing) => {
                    let differences = differences(model, existing);
                    if differences.is_empty() {
                        ModelPlan::Match { name }
                    } else {
                        ModelPlan::Conflict { name, differences }
                    }
                }
            }
        })
        .collect()
}

/// Each note's cards in template order. A verified archive has at least one
/// card for every note.
fn cards_by_note(archive: &Archive) -> HashMap<u64, Vec<&Card>> {
    let mut cards: HashMap<u64, Vec<&Card>> = HashMap::new();
    for card in &archive.cards {
        cards.entry(card.note_id).or_default().push(card);
    }
    for cards in cards.values_mut() {
        cards.sort_by_key(|card| card.ord);
    }
    cards
}

fn checkable<'a>(
    archive: &'a Archive,
    models: &[ModelPlan],
    target: &'a TargetState,
) -> Vec<NoteToCheck<'a>> {
    let matching: HashSet<&str> = models
        .iter()
        .filter_map(|model| match model {
            ModelPlan::Match { name } => Some(name.as_str()),
            _ => None,
        })
        .collect();
    let cards = cards_by_note(archive);
    // AnkiConnect also answers "no" for a deck that does not exist yet. It looks
    // for duplicates in the whole collection, so another deck gives the answer.
    let existing = |deck: &'a String| match target.decks.contains(deck) {
        true => deck,
        false => &target.default_deck,
    };
    archive
        .notes
        .iter()
        .filter(|note| matching.contains(note.model_name.as_str()))
        .map(|note| NoteToCheck {
            note_id: note.note_id,
            deck_name: existing(&cards[&note.note_id][0].deck_name),
            model_name: &note.model_name,
            fields: &note.fields,
            tags: &note.tags,
        })
        .collect()
}

/// Notes whose model already exists unchanged. Only for these can Anki tell
/// whether they are duplicates. May be empty.
pub fn notes_to_check<'a>(archive: &'a Archive, target: &'a TargetState) -> Vec<NoteToCheck<'a>> {
    checkable(archive, &plan_models(archive, target), target)
}

/// Plans the import. `addable` answers [`notes_to_check`], in the same order.
///
/// Models are matched by name and must be identical (kind, field order,
/// templates, CSS); media is matched by name and compared by SHA-256. Notes
/// are always created as new notes. Fails when `target` or `addable` leaves
/// something unanswered, rather than assuming there is no conflict.
pub fn plan_import(
    archive: &Archive,
    target: &TargetState,
    addable: &[bool],
) -> Result<ImportPlan, ExchangeError> {
    let models = plan_models(archive, target);
    let checked = checkable(archive, &models, target);

    let mut issues: Vec<String> = archive
        .media
        .iter()
        .filter(|media| !target.media_sha256.contains_key(&media.name))
        .map(|media| format!("media \"{}\" was not looked up", media.name))
        .collect();
    if addable.len() != checked.len() {
        issues.push(format!(
            "{} notes needed a duplicate check, got {} answers",
            checked.len(),
            addable.len()
        ));
    }
    if !issues.is_empty() {
        return Err(ExchangeError::new(
            "Cannot plan the import: the collection was not read completely",
            issues,
        ));
    }

    let media: Vec<_> = archive
        .media
        .iter()
        .map(|media| MediaPlan {
            name: media.name.clone(),
            action: match &target.media_sha256[&media.name] {
                None => MediaAction::Store,
                Some(sha256) if *sha256 == media.sha256 => MediaAction::SkipIdentical,
                Some(_) => MediaAction::Conflict,
            },
        })
        .collect();

    let existing_decks: HashSet<_> = target.decks.iter().collect();
    let mut deck_names: Vec<_> = archive.cards.iter().map(|card| &card.deck_name).collect();
    deck_names.sort_by(|a, b| js::compare(a, b));
    deck_names.dedup();
    let decks: Vec<_> = deck_names
        .into_iter()
        .map(|name| DeckPlan {
            name: name.clone(),
            action: if existing_decks.contains(name) {
                DeckAction::Exists
            } else {
                DeckAction::Create
            },
        })
        .collect();

    let mut blocked: BTreeMap<u64, BlockReason> = checked
        .iter()
        .zip(addable)
        .filter(|(_, addable)| !**addable)
        .map(|(note, _)| (note.note_id, BlockReason::DuplicateOrEmpty))
        .collect();
    let conflicting: HashSet<&str> = models
        .iter()
        .filter_map(|model| match model {
            ModelPlan::Conflict { name, .. } => Some(name.as_str()),
            _ => None,
        })
        .collect();
    for note in &archive.notes {
        if conflicting.contains(note.model_name.as_str()) {
            blocked.insert(note.note_id, BlockReason::ModelConflict);
        }
    }

    let cards = cards_by_note(archive);
    let notes: Vec<_> = archive
        .notes
        .iter()
        .map(|note| {
            let note_id = note.note_id;
            if let Some(&reason) = blocked.get(&note_id) {
                return NotePlan::Blocked { note_id, reason };
            }
            let cards = &cards[&note_id];
            let deck_name = &cards[0].deck_name;
            NotePlan::Create {
                note_id,
                deck_name: deck_name.clone(),
                moves: cards[1..]
                    .iter()
                    .filter(|card| card.deck_name != *deck_name)
                    .map(|card| CardMove {
                        ord: card.ord,
                        deck_name: card.deck_name.clone(),
                    })
                    .collect(),
            }
        })
        .collect();

    Ok(ImportPlan::complete(models, media, decks, notes))
}

impl ImportPlan {
    /// Adds the summary and whether the plan can be applied.
    pub(crate) fn complete(
        models: Vec<ModelPlan>,
        media: Vec<MediaPlan>,
        decks: Vec<DeckPlan>,
        notes: Vec<NotePlan>,
    ) -> Self {
        let summary = summarize(&models, &media, &decks, &notes);
        ImportPlan {
            can_apply: summary.model_conflicts == 0
                && summary.media_conflicts == 0
                && summary.notes_blocked == 0,
            models,
            media,
            decks,
            notes,
            summary,
        }
    }
}

fn summarize(
    models: &[ModelPlan],
    media: &[MediaPlan],
    decks: &[DeckPlan],
    notes: &[NotePlan],
) -> PlanSummary {
    let mut summary = PlanSummary::default();
    for model in models {
        match model {
            ModelPlan::Create { .. } => summary.models_to_create += 1,
            ModelPlan::Conflict { .. } => summary.model_conflicts += 1,
            ModelPlan::Match { .. } => {}
        }
    }
    for media in media {
        match media.action {
            MediaAction::Store => summary.media_to_store += 1,
            MediaAction::SkipIdentical => summary.media_identical += 1,
            MediaAction::Conflict => summary.media_conflicts += 1,
        }
    }
    summary.decks_to_create = decks
        .iter()
        .filter(|deck| deck.action == DeckAction::Create)
        .count();
    for note in notes {
        match note {
            NotePlan::Create { moves, .. } => {
                summary.notes_to_create += 1;
                summary.card_moves += moves.len();
            }
            NotePlan::Blocked { .. } => summary.notes_blocked += 1,
        }
    }
    summary
}
