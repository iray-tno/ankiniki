use indexmap::IndexMap;
use serde::ser::{Serialize, SerializeMap, Serializer};
use serde::Deserialize;

/// Raw note fields: names to stored values (HTML strings), unchanged.
///
/// Serialized in the order JavaScript enumerates object keys (array-index
/// names such as `"1"` first, ascending, then the rest in insertion order), so
/// both implementations write the same bytes.
///
/// Equality ignores order: the model defines the order of its fields.
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(transparent)]
pub struct RawFields(pub IndexMap<String, String>);

impl<K: Into<String>, V: Into<String>> FromIterator<(K, V)> for RawFields {
    fn from_iter<I: IntoIterator<Item = (K, V)>>(iter: I) -> Self {
        Self(
            iter.into_iter()
                .map(|(name, value)| (name.into(), value.into()))
                .collect(),
        )
    }
}

/// JavaScript array index: a canonical decimal integer below 2^32 - 1.
fn array_index(name: &str) -> Option<u32> {
    let index: u32 = name.parse().ok()?;
    (index != u32::MAX && index.to_string() == name).then_some(index)
}

impl RawFields {
    pub(crate) fn in_js_order(&self) -> Vec<(&String, &String)> {
        let mut entries: Vec<_> = self.0.iter().collect();
        // Stable: names that are not indexes keep their insertion order.
        entries.sort_by_key(|(name, _)| array_index(name).unwrap_or(u32::MAX));
        entries
    }
}

impl Serialize for RawFields {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let entries = self.in_js_order();
        let mut map = serializer.serialize_map(Some(entries.len()))?;
        for (name, value) in entries {
            map.serialize_entry(name, value)?;
        }
        map.end()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_index_names_first_like_javascript() {
        let fields: RawFields = ["b", "10", "01", "2", "4294967295", "a"]
            .into_iter()
            .map(|name| (name, ""))
            .collect();
        assert_eq!(
            serde_json::to_string(&fields).unwrap(),
            r#"{"2":"","10":"","b":"","01":"","4294967295":"","a":""}"#
        );
    }
}
