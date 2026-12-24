//! Works out what bringing an Anki collection up to date with a verified
//! archive would do. Same rules as `planExchangeArchiveUpdate` in
//! `@ankiniki/shared`. The caller reads the collection; nothing here writes.
//!
//! 1. Plan a plain import with [`crate::import_plan`].
//! 2. Read every note of the note types from [`matching_models`].
//! 3. Pass both to [`plan_update`].

use std::collections::{HashMap, HashSet};

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use unicode_normalization::UnicodeNormalization;

use crate::archive::Archive;
use crate::import_plan::{BlockReason, ImportPlan, ModelPlan, NotePlan};

/// A note as AnkiConnect `notesInfo` returns it. Other keys are ignored.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExistingNote {
    pub note_id: i64,
    pub model_name: String,
    pub fields: IndexMap<String, FieldValue>,
    pub tags: Vec<String>,
    /// Last edit in seconds since 1970. Older AnkiConnect versions leave it out.
    #[serde(rename = "mod")]
    pub modified: Option<i64>,
}

#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
pub struct FieldValue {
    pub value: String,
}

impl ExistingNote {
    pub(crate) fn field(&self, name: &str) -> Option<&str> {
        self.fields.get(name).map(|field| field.value.as_str())
    }
}

/// Why two notes count as the same note.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum MatchedBy {
    Id,
    FirstField,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct FieldChange {
    pub name: String,
    pub before: String,
    pub after: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteUpdate {
    /// Note ID in the archive.
    pub note_id: u64,
    /// The note in Anki that is changed.
    pub target_note_id: i64,
    pub matched_by: MatchedBy,
    pub fields: Vec<FieldChange>,
    /// Tags of the archive the note does not have. No tag is removed.
    pub tags_to_add: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum UpdateBlockReason {
    ModelConflict,
    DuplicateOrEmpty,
    /// More than one note could be the same note.
    Ambiguous,
    /// The note was edited in Anki after the archive was created.
    NewerInAnki,
    /// When the note was edited, or the archive created, is not known.
    AgeUnknown,
}

impl From<BlockReason> for UpdateBlockReason {
    fn from(reason: BlockReason) -> Self {
        match reason {
            BlockReason::ModelConflict => Self::ModelConflict,
            BlockReason::DuplicateOrEmpty => Self::DuplicateOrEmpty,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BlockedUpdate {
    pub note_id: u64,
    pub reason: UpdateBlockReason,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdatePlan {
    /// Note types, media, decks and notes to create, as in a plain import.
    pub create: ImportPlan,
    pub updates: Vec<NoteUpdate>,
    /// Archive IDs of notes that already have this content.
    pub unchanged: Vec<u64>,
    pub blocked: Vec<BlockedUpdate>,
    pub can_apply: bool,
}

/// Anki stores note text in NFC, so other forms are not a difference.
pub(crate) fn same_text(a: &str, b: &str) -> bool {
    a == b || a.nfc().eq(b.nfc())
}

/// Whole seconds since 1970 of an archive's `createdAt`, whose layout is already
/// verified. `None` for dates that do not exist, such as month 13.
pub(crate) fn seconds_since_1970(utc: &str) -> Option<i64> {
    let number = |start: usize, end: usize| utc.get(start..end)?.parse::<i64>().ok();
    let (year, month, day) = (number(0, 4)?, number(5, 7)?, number(8, 10)?);
    let (hour, minute, second) = (number(11, 13)?, number(14, 16)?, number(17, 19)?);
    let valid = (1..=12).contains(&month)
        && (1..=31).contains(&day)
        && (hour < 24 || (hour, minute, second) == (24, 0, 0))
        && minute < 60
        && second < 60;
    if !valid {
        return None;
    }
    // Counting years from March puts the leap day last.
    let (year, month) = if month > 2 {
        (year, month - 3)
    } else {
        (year - 1, month + 9)
    };
    let leap_days = year.div_euclid(4) - year.div_euclid(100) + year.div_euclid(400);
    let days = 365 * year + leap_days + (153 * month + 2) / 5 + day - 1 - 719_468;
    Some(((days * 24 + hour) * 60 + minute) * 60 + second)
}

/// Note types that already exist unchanged. Only their notes can be updated.
pub fn matching_models(plan: &ImportPlan) -> impl Iterator<Item = &str> {
    plan.models.iter().filter_map(|model| match model {
        ModelPlan::Match { name } => Some(name.as_str()),
        _ => None,
    })
}

/// Plans the update. `base` is the plain import of the same archive, and
/// `existing` holds every note of the note types from [`matching_models`].
///
/// Never guesses: a note that could be more than one note is blocked. An archive
/// note is the same note as one in Anki with an identical note type and either
/// the same note ID or, without that, the same first field. Updating replaces
/// the fields that differ and adds missing tags. Notes edited in Anki after the
/// archive was created are blocked unless `overwrite_newer`.
pub fn plan_update(
    archive: &Archive,
    base: &ImportPlan,
    existing: &[ExistingNote],
    overwrite_newer: bool,
) -> UpdatePlan {
    let first_fields: HashMap<&str, &str> = archive
        .models
        .iter()
        .map(|model| (model.name.as_str(), model.fields[0].as_str()))
        .collect();
    let updatable: HashSet<&str> = matching_models(base).collect();
    let mut by_id: HashMap<(&str, u64), &ExistingNote> = HashMap::new();
    let mut by_first_field: HashMap<(&str, String), Vec<&ExistingNote>> = HashMap::new();
    for note in existing {
        let model = note.model_name.as_str();
        if !updatable.contains(model) {
            continue;
        }
        if let Ok(id) = u64::try_from(note.note_id) {
            by_id.insert((model, id), note);
        }
        if let Some(text) = note.field(first_fields[model]) {
            let key = (model, text.nfc().collect());
            by_first_field.entry(key).or_default().push(note);
        }
    }

    let counterparts: Vec<_> = archive
        .notes
        .iter()
        .map(|note| {
            let model = note.model_name.as_str();
            let same_id = by_id.get(&(model, note.note_id)).copied();
            let mut found: Vec<&ExistingNote> = same_id.into_iter().collect();
            let first = &note.fields.0[first_fields[model]];
            if !first.is_empty() {
                let same = by_first_field.get(&(model, first.nfc().collect()));
                for other in same.into_iter().flatten() {
                    if found.iter().all(|note| note.note_id != other.note_id) {
                        found.push(other);
                    }
                }
            }
            let matched_by = match same_id {
                Some(_) => MatchedBy::Id,
                None => MatchedBy::FirstField,
            };
            (matched_by, found)
        })
        .collect();
    let mut claims: HashMap<i64, usize> = HashMap::new();
    for note in counterparts.iter().flat_map(|(_, found)| found) {
        *claims.entry(note.note_id).or_default() += 1;
    }

    let created_at = seconds_since_1970(&archive.manifest.created_at);
    let base_notes: HashMap<u64, &NotePlan> = base
        .notes
        .iter()
        .map(|plan| match plan {
            NotePlan::Create { note_id, .. } | NotePlan::Blocked { note_id, .. } => {
                (*note_id, plan)
            }
        })
        .collect();
    let mut creates = Vec::new();
    let mut updates = Vec::new();
    let mut unchanged = Vec::new();
    let mut blocked = Vec::new();
    for (note, (matched_by, found)) in archive.notes.iter().zip(counterparts) {
        let note_id = note.note_id;
        let mut block = |reason| blocked.push(BlockedUpdate { note_id, reason });
        let current = match found[..] {
            [] => {
                match base_notes[&note_id] {
                    NotePlan::Blocked { reason, .. } => block((*reason).into()),
                    create => creates.push(create.clone()),
                }
                continue;
            }
            [current] if claims[&current.note_id] == 1 => current,
            _ => {
                block(UpdateBlockReason::Ambiguous);
                continue;
            }
        };
        let fields: Vec<_> = note
            .fields
            .in_js_order()
            .into_iter()
            .filter(|(name, after)| {
                !current
                    .field(name)
                    .is_some_and(|before| same_text(before, after))
            })
            .map(|(name, after)| FieldChange {
                name: name.clone(),
                before: current.field(name).unwrap_or_default().into(),
                after: after.clone(),
            })
            .collect();
        // Anki ignores case when comparing tags.
        let tags: HashSet<_> = current.tags.iter().map(|tag| tag.to_lowercase()).collect();
        let tags_to_add: Vec<_> = note
            .tags
            .iter()
            .filter(|tag| !tags.contains(&tag.to_lowercase()))
            .cloned()
            .collect();
        // Adding a tag loses nothing, so only replaced text needs an age.
        let age_problem = if fields.is_empty() || overwrite_newer {
            None
        } else {
            match (current.modified, created_at) {
                (Some(modified), Some(created_at)) => {
                    (modified > created_at).then_some(UpdateBlockReason::NewerInAnki)
                }
                _ => Some(UpdateBlockReason::AgeUnknown),
            }
        };
        if fields.is_empty() && tags_to_add.is_empty() {
            unchanged.push(note_id);
        } else if note.fields.0[first_fields[note.model_name.as_str()]].is_empty() {
            block(UpdateBlockReason::DuplicateOrEmpty);
        } else if let Some(reason) = age_problem {
            block(reason);
        } else {
            updates.push(NoteUpdate {
                note_id,
                target_note_id: current.note_id,
                matched_by,
                fields,
                tags_to_add,
            });
        }
    }

    // Cards of existing notes stay where they are, so their decks are not needed.
    let mut used_decks: HashSet<&str> = HashSet::new();
    for plan in &creates {
        if let NotePlan::Create {
            deck_name, moves, ..
        } = plan
        {
            used_decks.insert(deck_name);
            used_decks.extend(moves.iter().map(|card| card.deck_name.as_str()));
        }
    }
    let decks = base
        .decks
        .iter()
        .filter(|deck| used_decks.contains(deck.name.as_str()))
        .cloned()
        .collect();
    let create = ImportPlan::complete(base.models.clone(), base.media.clone(), decks, creates);
    UpdatePlan {
        can_apply: create.can_apply && blocked.is_empty(),
        create,
        updates,
        unchanged,
        blocked,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_archive_timestamps_like_date_parse() {
        // Expected values from Date.parse, rounded down to seconds.
        for (text, expected) in [
            ("1970-01-01T00:00:00Z", Some(0)),
            ("2000-02-29T12:34:56Z", Some(951_827_696)),
            ("2026-12-23T09:00:00.999Z", Some(1_798_016_400)),
            ("2100-03-01T00:00:00Z", Some(4_107_542_400)),
            ("1969-12-31T23:59:59.500Z", Some(-1)),
            ("2026-01-01T24:00:00Z", Some(1_767_312_000)),
            // JavaScript carries this one over to March.
            ("2026-02-30T00:00:00Z", Some(1_772_409_600)),
            ("2026-13-01T00:00:00Z", None),
            ("2026-01-32T00:00:00Z", None),
            ("2026-01-01T24:00:01Z", None),
            ("2026-01-01T00:60:00Z", None),
        ] {
            assert_eq!(seconds_since_1970(text), expected, "{text}");
        }
    }
}
