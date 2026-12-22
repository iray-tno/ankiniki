//! JavaScript text rules the exchange format depends on. Rust's own rules
//! differ slightly, which would change file bytes or media names.

use std::cmp::Ordering;

/// Characters matched by `\s` and removed by `trim()`, as a regex class body.
pub(crate) const WHITESPACE_CLASS: &str = r"\t\n\x0B\x0C\r \x{A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}";

fn is_whitespace(c: char) -> bool {
    // Unicode White_Space includes U+0085 but not U+FEFF; JavaScript is the reverse.
    c == '\u{FEFF}' || (c.is_whitespace() && c != '\u{85}')
}

pub(crate) fn trim(text: &str) -> &str {
    text.trim_matches(is_whitespace)
}

/// Compares by UTF-16 code units, as `<` and `sort()` do.
pub(crate) fn compare(a: &str, b: &str) -> Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

/// `decodeURIComponent`, or `None` when the text is malformed.
pub(crate) fn decode_uri_component(text: &str) -> Option<String> {
    let mut bytes = Vec::with_capacity(text.len());
    let mut rest = text.bytes();
    while let Some(byte) = rest.next() {
        if byte != b'%' {
            bytes.push(byte);
            continue;
        }
        let high = char::from(rest.next()?).to_digit(16)?;
        let low = char::from(rest.next()?).to_digit(16)?;
        bytes.push((high * 16 + low) as u8);
    }
    String::from_utf8(bytes).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn follows_javascript_text_rules() {
        assert_eq!(trim("\u{FEFF}\u{3000}a\u{85}\n"), "a\u{85}");
        assert_eq!(compare("\u{1F600}", "\u{FF61}"), Ordering::Less);
        assert_eq!(decode_uri_component("%E5%9B%b3 a").as_deref(), Some("図 a"));
        for malformed in ["100%", "%4", "%zz", "%+1", "%FF"] {
            assert_eq!(decode_uri_component(malformed), None, "{malformed}");
        }
    }
}
