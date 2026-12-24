//! Portable exchange data for Ankiniki: parsing, validation and serialization.
//!
//! By default this crate has no Anki, HTTP, file system or Tauri dependency; the
//! `anki-connect` feature adds an AnkiConnect client over HTTP, and `sqlite`
//! reads deck packages. `collection` keeps notes and reviews in a SQLite file. It follows
//! the same contracts as `@ankiniki/shared` and is tested with the same
//! fixtures. See `docs/design/anki-exchange.md`.

#[cfg(feature = "anki-connect")]
pub mod anki_connect;
pub mod archive;
mod archive_schema;
pub mod card_render;
pub mod card_sounds;
#[cfg(feature = "collection")]
pub mod collection;
mod consistency;
#[cfg(feature = "sqlite")]
pub mod deck_package;
mod error;
mod fields;
pub mod import_plan;
mod js;
mod json;
mod media_refs;
mod notes;
mod template;
pub mod update_plan;
pub mod update_undo;

pub use error::ExchangeError;
pub use fields::RawFields;
pub use media_refs::{archive_media_references, field_media_references, model_media_references};
pub use notes::{parse_note_records, serialize_note_records, NoteRecord};
