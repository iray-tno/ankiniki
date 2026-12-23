use std::collections::BTreeSet;
use std::sync::LazyLock;

use regex::{Captures, Regex};

use crate::archive::{Model, Note};
use crate::js;

/// Compiles a pattern where `WS` inside a class stands for JavaScript's `\s`.
fn pattern(source: &str) -> Regex {
    Regex::new(&source.replace("WS", js::WHITESPACE_CLASS)).expect("static pattern")
}

static SOUND_TAG: LazyLock<Regex> = LazyLock::new(|| pattern(r"\[sound:([^\]]+)\]"));
static MEDIA_ATTRIBUTE: LazyLock<Regex> = LazyLock::new(|| {
    pattern(
        r#"<(?i-u:img|audio|video|source|track|embed|object)(?-u:\b)[^>]*?[WS](?i-u:src|data)[WS]*=[WS]*(?:"([^"]*)"|'([^']*)'|([^WS>]+))"#,
    )
});
static CSS_URL: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"(?i-u:url)\([WS]*(?:"([^"]*)"|'([^']*)'|([^)WS]+))[WS]*\)"#));
/// The closing delimiter may also open the next name, so the search resumes at
/// the end of the name rather than after the match.
static UNDERSCORE_FILE: LazyLock<Regex> =
    LazyLock::new(|| pattern(r#"["'(WS](_[^"'()WS<>]+\.[A-Za-z0-9]+)["')WS]"#));
static HTML_ENTITY: LazyLock<Regex> = LazyLock::new(|| pattern("&(amp|lt|gt|quot|apos|#39);"));

pub(crate) fn decode_entities(raw: &str) -> String {
    HTML_ENTITY
        .replace_all(raw, |entity: &Captures| match &entity[1] {
            "amp" => "&",
            "lt" => "<",
            "gt" => ">",
            "quot" => "\"",
            _ => "'",
        })
        .into_owned()
}

fn decode_reference(raw: &str) -> String {
    let unescaped = decode_entities(raw);
    js::decode_uri_component(&unescaped).unwrap_or(unescaped)
}

/// Not empty, a fragment, protocol-relative, or prefixed with a URL scheme.
fn is_local_reference(name: &str) -> bool {
    let has_scheme = name.split_once(':').is_some_and(|(scheme, _)| {
        scheme.starts_with(|c: char| c.is_ascii_alphabetic())
            && scheme
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '+' | '.' | '-'))
    });
    !name.is_empty() && !has_scheme && !name.starts_with("//") && !name.starts_with('#')
}

fn add(raw: &str, names: &mut BTreeSet<String>) {
    let name = decode_reference(js::trim(raw));
    if is_local_reference(&name) {
        names.insert(name);
    }
}

fn collect(text: &str, pattern: &Regex, names: &mut BTreeSet<String>) {
    for captures in pattern.captures_iter(text) {
        if let Some(raw) = captures.iter().skip(1).flatten().next() {
            add(raw.as_str(), names);
        }
    }
}

fn collect_field(value: &str, names: &mut BTreeSet<String>) {
    collect(value, &SOUND_TAG, names);
    collect(value, &MEDIA_ATTRIBUTE, names);
}

fn collect_model(model: &Model, names: &mut BTreeSet<String>) {
    let templates = model.templates.iter().flat_map(|t| [&t.front, &t.back]);
    for text in std::iter::once(&model.css).chain(templates) {
        collect_field(text, names);
        collect(text, &CSS_URL, names);
        let padded = format!(" {text} ");
        let mut start = 0;
        while let Some(captures) = UNDERSCORE_FILE.captures_at(&padded, start) {
            let name = captures.get(1).expect("group 1 always participates");
            add(name.as_str(), names);
            start = name.end();
        }
    }
}

fn sorted(names: BTreeSet<String>) -> Vec<String> {
    let mut names: Vec<_> = names.into_iter().collect();
    names.sort_by(|a, b| js::compare(a, b));
    names
}

/// Media file names referenced from a note field (`[sound:]` and media tags).
pub fn field_media_references(value: &str) -> Vec<String> {
    let mut names = BTreeSet::new();
    collect_field(value, &mut names);
    sorted(names)
}

/// Media referenced from templates or CSS: media tags, CSS `url()` and quoted
/// `_`-prefixed file names, which Anki keeps as template assets.
pub fn model_media_references(model: &Model) -> Vec<String> {
    let mut names = BTreeSet::new();
    collect_model(model, &mut names);
    sorted(names)
}

/// Every media name the notes and the models they use reference.
pub fn archive_media_references(models: &[Model], notes: &[Note]) -> Vec<String> {
    let mut names = BTreeSet::new();
    for model in models {
        if notes.iter().any(|note| note.model_name == model.name) {
            collect_model(model, &mut names);
        }
    }
    for value in notes.iter().flat_map(|note| note.fields.0.values()) {
        collect_field(value, &mut names);
    }
    sorted(names)
}
