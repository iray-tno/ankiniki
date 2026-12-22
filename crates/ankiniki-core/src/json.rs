//! Strict JSON reading that reports every problem with its path.

use serde::Serialize;
use serde_json::{Map, Value};

use crate::RawFields;

/// Largest integer JavaScript numbers represent exactly.
const MAX_SAFE_INTEGER: u64 = (1 << 53) - 1;

/// A location in the document plus the shared list of problems.
pub(crate) struct Reader<'a> {
    pub issues: &'a mut Vec<String>,
}

pub(crate) fn join(path: &str, key: impl std::fmt::Display) -> String {
    if path.is_empty() {
        key.to_string()
    } else {
        format!("{path}.{key}")
    }
}

impl Reader<'_> {
    pub fn issue(&mut self, path: &str, message: impl std::fmt::Display) {
        let path = if path.is_empty() { "(root)" } else { path };
        self.issues.push(format!("{path}: {message}"));
    }

    /// An object that has no keys other than `keys`.
    pub fn object<'v>(
        &mut self,
        value: &'v Value,
        path: &str,
        keys: &[&str],
    ) -> Option<&'v Map<String, Value>> {
        let Value::Object(map) = value else {
            self.issue(path, "Expected an object");
            return None;
        };
        for key in map.keys().filter(|key| !keys.contains(&key.as_str())) {
            self.issue(path, format_args!("Unrecognized key \"{key}\""));
        }
        Some(map)
    }

    fn required<'v>(
        &mut self,
        map: &'v Map<String, Value>,
        path: &str,
        key: &str,
    ) -> Option<&'v Value> {
        let value = map.get(key);
        if value.is_none() {
            self.issue(&join(path, key), "Required");
        }
        value
    }

    pub fn string(&mut self, map: &Map<String, Value>, path: &str, key: &str) -> Option<String> {
        let value = self.required(map, path, key)?;
        self.as_string(value, &join(path, key))
    }

    /// A required value of the root object, read by `read`.
    pub fn nested<T>(
        &mut self,
        map: &Map<String, Value>,
        key: &str,
        read: impl FnOnce(&mut Self, &Value, &str) -> Option<T>,
    ) -> Option<T> {
        let value = self.required(map, "", key)?;
        read(self, value, key)
    }

    pub fn as_string(&mut self, value: &Value, path: &str) -> Option<String> {
        match value {
            Value::String(text) => Some(text.clone()),
            _ => {
                self.issue(path, "Expected a string");
                None
            }
        }
    }

    pub fn non_empty(&mut self, map: &Map<String, Value>, path: &str, key: &str) -> Option<String> {
        let value = self.required(map, path, key)?;
        self.as_non_empty(value, &join(path, key))
    }

    pub fn as_non_empty(&mut self, value: &Value, path: &str) -> Option<String> {
        let text = self.as_string(value, path)?;
        if text.is_empty() {
            self.issue(path, "Must not be empty");
            return None;
        }
        Some(text)
    }

    /// An integer of at least `min` that JavaScript represents exactly.
    pub fn integer(
        &mut self,
        map: &Map<String, Value>,
        path: &str,
        key: &str,
        min: u64,
    ) -> Option<u64> {
        let value = self.required(map, path, key)?;
        let number = as_integer(value).filter(|number| *number >= min);
        if number.is_none() {
            self.issue(
                &join(path, key),
                format_args!("Expected an integer from {min} to {MAX_SAFE_INTEGER}"),
            );
        }
        number
    }

    pub fn array<T>(
        &mut self,
        map: &Map<String, Value>,
        path: &str,
        key: &str,
        item: impl FnMut(&mut Self, &Value, &str) -> Option<T>,
    ) -> Option<Vec<T>> {
        let value = self.required(map, path, key)?;
        self.as_array(value, &join(path, key), item)
    }

    /// Reads every item, so problems in later items are reported as well.
    pub fn as_array<T>(
        &mut self,
        value: &Value,
        path: &str,
        mut item: impl FnMut(&mut Self, &Value, &str) -> Option<T>,
    ) -> Option<Vec<T>> {
        let Value::Array(values) = value else {
            self.issue(path, "Expected an array");
            return None;
        };
        let items: Vec<Option<T>> = values
            .iter()
            .enumerate()
            .map(|(index, value)| item(self, value, &join(path, index)))
            .collect();
        items.into_iter().collect()
    }

    pub fn raw_fields(&mut self, map: &Map<String, Value>, path: &str) -> Option<RawFields> {
        let value = self.required(map, path, "fields")?;
        let fields = value.as_object().filter(|fields| !fields.is_empty());
        let fields: Option<RawFields> = fields.and_then(|fields| {
            fields
                .iter()
                .map(|(name, value)| match value {
                    Value::String(value) if !name.is_empty() => Some((name.clone(), value.clone())),
                    _ => None,
                })
                .collect::<Option<Vec<_>>>()
                .map(|fields| fields.into_iter().collect())
        });
        if fields.is_none() {
            self.issue(
                &join(path, "fields"),
                "Fields must be a non-empty object with non-empty names and string values",
            );
        }
        fields
    }
}

/// JSON does not distinguish `1` from `1.0`, so both are integers.
pub(crate) fn as_integer(value: &Value) -> Option<u64> {
    let number = match value.as_u64() {
        Some(number) => number,
        None => {
            let number = value.as_f64()?;
            if number.fract() != 0.0 || !(0.0..=MAX_SAFE_INTEGER as f64).contains(&number) {
                return None;
            }
            number as u64
        }
    };
    (number <= MAX_SAFE_INTEGER).then_some(number)
}

/// Two-space indented JSON with a final newline, as the TypeScript side writes.
pub(crate) fn to_pretty_json(value: &impl Serialize) -> String {
    let mut text =
        serde_json::to_string_pretty(value).expect("exchange data always serializes to JSON");
    text.push('\n');
    text
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn accepts_only_exact_non_negative_integers() {
        let parse = |text: &str| as_integer(&serde_json::from_str(text).unwrap());
        assert_eq!(parse("1"), Some(1));
        assert_eq!(parse("1.0"), Some(1));
        assert_eq!(parse("1e3"), Some(1000));
        assert_eq!(parse("9007199254740991"), Some(MAX_SAFE_INTEGER));
        for invalid in ["9007199254740992", "-1", "1.5", "1e300", "\"1\"", "null"] {
            assert_eq!(parse(invalid), None, "{invalid}");
        }
    }

    #[test]
    fn writes_the_same_layout_as_json_stringify() {
        let value = json!({ "a": [], "b": ["\u{8}\u{c}\u{1f}\u{7f}\u{2028}/\"\\"] });
        assert_eq!(
            to_pretty_json(&value),
            "{\n  \"a\": [],\n  \"b\": [\n    \"\\b\\f\\u001f\u{7f}\u{2028}/\\\"\\\\\"\n  ]\n}\n"
        );
    }
}
