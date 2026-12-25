//! Versioned exchange archive (`ankiniki-exchange` v1): note content plus model
//! definitions, the deck of each card and referenced media. Not a collection
//! backup. See `docs/reference/exchange-archive.md`.

use std::collections::HashSet;

use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::archive_schema::{
    read_card, read_manifest, read_media, read_model, read_note, read_section,
};
use crate::consistency::find_issues;
use crate::json::{as_integer, to_pretty_json, Reader};
use crate::{js, ExchangeError, RawFields};

pub const ARCHIVE_FORMAT: &str = "ankiniki-exchange";
pub const ARCHIVE_FORMAT_VERSION: u64 = 1;

const MANIFEST: &str = "manifest.json";
const MODELS: &str = "models.json";
const NOTES: &str = "notes.json";
const CARDS: &str = "cards.json";
const MEDIA: &str = "media.json";

/// Archive files: path → bytes. Zip handling is up to the caller.
pub type ArchiveFiles = IndexMap<String, Vec<u8>>;

// `Deserialize` on the types below only maps JSON to Rust. `build_archive_files`
// and `read_archive_files` do the validation.

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ModelKind {
    Standard,
    Cloze,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Template {
    pub name: String,
    pub front: String,
    pub back: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Model {
    pub name: String,
    pub kind: ModelKind,
    pub fields: Vec<String>,
    pub templates: Vec<Template>,
    pub css: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Note {
    pub note_id: u64,
    pub model_name: String,
    pub tags: Vec<String>,
    pub fields: RawFields,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Card {
    pub card_id: u64,
    pub note_id: u64,
    /// Template index for standard models; cloze number minus one for cloze.
    pub ord: u64,
    pub deck_name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Media {
    pub name: String,
    pub sha256: String,
    pub byte_length: u64,
    /// `media/<sha256>`; files with equal content share one path.
    pub path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Generator {
    pub name: String,
    pub version: String,
}

/// Where the content came from.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(
    tag = "kind",
    rename_all = "lowercase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum Source {
    AnkiConnect {
        anki_connect_version: u64,
        decks: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        query: Option<String>,
    },
    /// Cards of a lesson, which may never have been in Anki.
    Lesson {
        package_id: String,
        revision: u64,
        decks: Vec<String>,
    },
}

impl Source {
    pub fn decks(&self) -> &[String] {
        match self {
            Self::AnkiConnect { decks, .. } | Self::Lesson { decks, .. } => decks,
        }
    }
}

/// Fixed for v1 so readers never have to guess what is included.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Guarantees {
    pub note_content: bool,
    pub model_definitions: bool,
    pub card_decks: bool,
    pub media: bool,
    pub note_guids: bool,
    pub scheduling: bool,
    pub consistent_snapshot: bool,
}

pub const ARCHIVE_GUARANTEES: Guarantees = Guarantees {
    note_content: true,
    model_definitions: true,
    card_decks: true,
    media: true,
    note_guids: false,
    scheduling: false,
    consistent_snapshot: false,
};

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Counts {
    pub models: u64,
    pub notes: u64,
    pub cards: u64,
    pub media: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ArchiveFile {
    pub path: String,
    pub sha256: String,
    pub byte_length: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: String,
    pub format_version: u64,
    pub created_at: String,
    pub generator: Generator,
    pub source: Source,
    pub guarantees: Guarantees,
    pub counts: Counts,
    pub files: Vec<ArchiveFile>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MediaInput {
    pub name: String,
    pub bytes: Vec<u8>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArchiveInput {
    /// UTC timestamp such as `2026-12-23T09:00:00Z`.
    pub created_at: String,
    pub generator: Generator,
    pub source: Source,
    pub models: Vec<Model>,
    pub notes: Vec<Note>,
    pub cards: Vec<Card>,
    pub media: Vec<MediaInput>,
}

/// Parsed, verified archive content.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Archive {
    pub manifest: Manifest,
    pub models: Vec<Model>,
    pub notes: Vec<Note>,
    pub cards: Vec<Card>,
    pub media: Vec<Media>,
    /// Keyed by `media/<sha256>`.
    pub media_bytes: ArchiveFiles,
}

fn sha256_hex(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect()
}

fn fail_if_any(message: &str, issues: Vec<String>) -> Result<(), ExchangeError> {
    if issues.is_empty() {
        return Ok(());
    }
    Err(ExchangeError::new(message, issues))
}

// ── Writing ─────────────────────────────────────────────────────────────────

fn to_value(section: &impl Serialize) -> Value {
    serde_json::to_value(section).expect("exchange data always serializes to JSON")
}

/// Builds the archive's files in a deterministic order, manifest first.
///
/// The bytes equal what `buildExchangeArchiveFiles` in `@ankiniki/shared`
/// writes for the same input. Fails with every problem found instead of
/// returning a partial archive.
pub fn build_archive_files(input: &ArchiveInput) -> Result<ArchiveFiles, ExchangeError> {
    let mut models = input.models.clone();
    models.sort_by(|a, b| js::compare(&a.name, &b.name));
    let mut notes = input.notes.clone();
    notes.sort_by_key(|note| note.note_id);
    let mut cards = input.cards.clone();
    cards.sort_by_key(|card| card.card_id);

    let mut media_files = Vec::new();
    let mut media = Vec::new();
    for MediaInput { name, bytes } in &input.media {
        let sha256 = sha256_hex(bytes);
        let path = format!("media/{sha256}");
        media_files.push((path.clone(), bytes));
        media.push(Media {
            name: name.clone(),
            sha256,
            byte_length: bytes.len() as u64,
            path,
        });
    }
    media.sort_by(|a, b| js::compare(&a.name, &b.name));
    media_files.sort();

    // Typed input can still hold empty names, unsafe IDs and the like, so it
    // goes through the same schema checks as archives being read.
    let mut issues = Vec::new();
    read_section(&mut issues, MODELS, &to_value(&models), read_model);
    read_section(&mut issues, NOTES, &to_value(&notes), read_note);
    read_section(&mut issues, CARDS, &to_value(&cards), read_card);
    read_section(&mut issues, MEDIA, &to_value(&media), read_media);
    fail_if_any("Invalid archive content", issues)?;
    fail_if_any(
        "Archive content is inconsistent",
        find_issues(&models, &notes, &cards, &media),
    )?;

    let mut files = ArchiveFiles::new();
    files.insert(MODELS.into(), to_pretty_json(&models).into_bytes());
    files.insert(NOTES.into(), to_pretty_json(&notes).into_bytes());
    files.insert(CARDS.into(), to_pretty_json(&cards).into_bytes());
    files.insert(MEDIA.into(), to_pretty_json(&media).into_bytes());
    for (path, bytes) in media_files {
        files.insert(path, bytes.clone());
    }

    let manifest = Manifest {
        format: ARCHIVE_FORMAT.into(),
        format_version: ARCHIVE_FORMAT_VERSION,
        created_at: input.created_at.clone(),
        generator: input.generator.clone(),
        source: input.source.clone(),
        guarantees: ARCHIVE_GUARANTEES,
        counts: Counts {
            models: models.len() as u64,
            notes: notes.len() as u64,
            cards: cards.len() as u64,
            media: media.len() as u64,
        },
        files: files
            .iter()
            .map(|(path, bytes)| ArchiveFile {
                path: path.clone(),
                sha256: sha256_hex(bytes),
                byte_length: bytes.len() as u64,
            })
            .collect(),
    };
    parse_manifest(&to_value(&manifest))?;

    let mut archive = ArchiveFiles::new();
    archive.insert(MANIFEST.into(), to_pretty_json(&manifest).into_bytes());
    archive.extend(files);
    Ok(archive)
}

// ── Reading ─────────────────────────────────────────────────────────────────

fn parse_manifest(value: &Value) -> Result<Manifest, ExchangeError> {
    let mut issues = Vec::new();
    let manifest = read_manifest(
        &mut Reader {
            issues: &mut issues,
        },
        value,
    );
    match manifest {
        Some(manifest) if issues.is_empty() => Ok(manifest),
        _ => Err(ExchangeError::new("Invalid archive manifest", issues)),
    }
}

fn read_json(files: &ArchiveFiles, path: &str) -> Result<Value, ExchangeError> {
    let error = |message: String| ExchangeError::new(message, Vec::new());
    let bytes = files
        .get(path)
        .ok_or_else(|| error(format!("Archive is missing {path}")))?;
    // A leading byte order mark is ignored, as TextDecoder does.
    let bytes = bytes.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(bytes);
    serde_json::from_slice(bytes)
        .map_err(|cause| error(format!("{path} is not valid UTF-8 JSON: {cause}")))
}

fn verify_files(files: &ArchiveFiles, manifest: &Manifest) -> Vec<String> {
    let mut issues = Vec::new();
    let listed: HashSet<&str> = manifest.files.iter().map(|f| f.path.as_str()).collect();
    if listed.len() != manifest.files.len() {
        issues.push(format!("{MANIFEST} lists a file more than once"));
    }
    for required in [MODELS, NOTES, CARDS, MEDIA] {
        if !listed.contains(required) {
            issues.push(format!("{MANIFEST} does not list {required}"));
        }
    }
    for file in &manifest.files {
        let path = &file.path;
        match files.get(path) {
            None => issues.push(format!("{path} is listed but missing")),
            Some(bytes) if bytes.len() as u64 != file.byte_length => issues.push(format!(
                "{path} is {} bytes, manifest says {}",
                bytes.len(),
                file.byte_length
            )),
            Some(bytes) if sha256_hex(bytes) != file.sha256 => {
                issues.push(format!("{path} does not match its SHA-256"));
            }
            Some(_) => {}
        }
    }
    for path in files.keys() {
        if path != MANIFEST && !listed.contains(path.as_str()) {
            issues.push(format!("{path} is not listed in {MANIFEST}"));
        }
    }
    issues
}

/// Parses and verifies archive files: format and version first, then file
/// hashes and sizes, schemas and cross-file consistency. Rejects unknown
/// versions, unknown keys and files the manifest does not list.
pub fn read_archive_files(files: &ArchiveFiles) -> Result<Archive, ExchangeError> {
    let raw = read_json(files, MANIFEST)?;
    let header = |key: &str| raw.get(key).unwrap_or(&Value::Null);
    if header("format") != ARCHIVE_FORMAT {
        return Err(ExchangeError::new(
            format!(
                "Not an {ARCHIVE_FORMAT} archive (manifest format: {})",
                header("format")
            ),
            Vec::new(),
        ));
    }
    if as_integer(header("formatVersion")) != Some(ARCHIVE_FORMAT_VERSION) {
        return Err(ExchangeError::new(
            format!(
                "Unsupported {ARCHIVE_FORMAT} version {}; this version reads {ARCHIVE_FORMAT_VERSION}",
                header("formatVersion")
            ),
            Vec::new(),
        ));
    }
    let manifest = parse_manifest(&raw)?;
    fail_if_any(
        "Archive files failed verification",
        verify_files(files, &manifest),
    )?;

    let mut issues = Vec::new();
    let models = read_section(&mut issues, MODELS, &read_json(files, MODELS)?, read_model);
    let notes = read_section(&mut issues, NOTES, &read_json(files, NOTES)?, read_note);
    let cards = read_section(&mut issues, CARDS, &read_json(files, CARDS)?, read_card);
    let media = read_section(&mut issues, MEDIA, &read_json(files, MEDIA)?, read_media);
    fail_if_any("Archive content failed validation", issues)?;

    let mut issues = Vec::new();
    let mut media_bytes = ArchiveFiles::new();
    for entry in &media {
        // Every file present is listed with this size, as checked above.
        match files.get(&entry.path) {
            None => issues.push(format!(
                "Media \"{}\" file {} is not listed",
                entry.name, entry.path
            )),
            Some(bytes) if bytes.len() as u64 != entry.byte_length => issues.push(format!(
                "Media \"{}\" size does not match {}",
                entry.name, entry.path
            )),
            Some(bytes) => {
                media_bytes.insert(entry.path.clone(), bytes.clone());
            }
        }
    }
    let described: HashSet<_> = media.iter().map(|entry| &entry.path).collect();
    for path in files.keys() {
        if path.starts_with("media/") && !described.contains(path) {
            issues.push(format!("{path} is not described in {MEDIA}"));
        }
    }
    for (label, listed, actual) in [
        ("models", manifest.counts.models, models.len()),
        ("notes", manifest.counts.notes, notes.len()),
        ("cards", manifest.counts.cards, cards.len()),
        ("media", manifest.counts.media, media.len()),
    ] {
        if listed != actual as u64 {
            issues.push(format!(
                "manifest counts {listed} {label}, archive has {actual}"
            ));
        }
    }
    issues.extend(find_issues(&models, &notes, &cards, &media));
    fail_if_any("Archive content is inconsistent", issues)?;

    Ok(Archive {
        manifest,
        models,
        notes,
        cards,
        media,
        media_bytes,
    })
}
