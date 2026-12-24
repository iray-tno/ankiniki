//! Reads which notes a deck package (`.apkg`) holds. Needs the `sqlite` feature.

use rusqlite::{Connection, MAIN_DB};

/// The file inside a package that lists its notes, by format. Ankiniki's
/// backups have the first one; old packages only the second.
pub const COLLECTION_FILES: [&str; 2] = ["collection.anki21", "collection.anki2"];

/// In a package with this file, `collection.anki2` is a stand-in that asks to
/// update Anki, and the notes cannot be listed here.
pub const NEWER_COLLECTION_FILE: &str = "collection.anki21b";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PackageNote {
    pub id: i64,
    /// Last edit in seconds since 1970.
    pub modified: i64,
}

/// `collection` is the content of one of [`COLLECTION_FILES`].
pub fn package_notes(collection: &[u8]) -> Result<Vec<PackageNote>, String> {
    let read = || {
        let mut db = Connection::open_in_memory()?;
        db.deserialize_read_exact(MAIN_DB, collection, collection.len(), true)?;
        let mut statement = db.prepare("select id, mod from notes")?;
        let notes = statement.query_map([], |row| {
            Ok(PackageNote {
                id: row.get(0)?,
                modified: row.get(1)?,
            })
        })?;
        notes.collect::<rusqlite::Result<_>>()
    };
    read().map_err(|e| format!("Not a readable deck package: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_what_is_not_a_collection() {
        assert!(package_notes(b"not a database").is_err());
        assert!(package_notes(b"").is_err());
    }
}
