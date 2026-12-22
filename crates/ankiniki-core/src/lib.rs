//! Portable exchange data for Ankiniki: parsing, validation and serialization.
//!
//! This crate has no Anki, HTTP, file system or Tauri dependency. It follows
//! the same contracts as `@ankiniki/shared` and is tested with the same
//! fixtures. See `docs/design/anki-exchange.md`.

mod error;
mod fields;
mod json;
mod notes;

pub use error::ExchangeError;
pub use fields::RawFields;
pub use notes::{parse_note_records, serialize_note_records, NoteRecord};
