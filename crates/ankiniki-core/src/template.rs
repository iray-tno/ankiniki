//! Anki's card templates: replaces fields, sections and filters as Anki does.
//! The expected results in the tests are what Anki 26.09 rendered. Entities
//! other than the common ones stay as they are, and `[latex]` is not drawn.

use std::fmt::Write;
use std::sync::LazyLock;

use regex::{Captures, Regex};
use sha2::{Digest, Sha256};

use crate::media_refs::decode_entities;

/// What a template can refer to.
pub(crate) struct Content<'a> {
    pub field: &'a dyn Fn(&str) -> Option<&'a str>,
    /// `Tags`, `Deck` and the like, and whether it is a section's condition. A
    /// field of the same name comes first.
    pub special: &'a dyn Fn(&str, bool) -> Option<String>,
    /// Position of the template, or of the cloze number, from 0.
    pub ord: i64,
    pub question: bool,
    /// What the input box of `{{type:Field}}` becomes.
    pub type_box: &'a dyn Fn(&str) -> String,
}

/// A reading in brackets after its word, as the Japanese support writes it.
static READING: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r" ?([^ >]+?)\[(.+?)\]").expect("static pattern"));
static EMPTY_FIELD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:\s|</?(?:br|div) ?/?>)*$").expect("static pattern"));
static CLOZE_PART: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\{\{c(\d+(?:,\d+)*)::|\}\}").expect("static pattern"));
static HTML: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?si)<!--.*?-->|<style.*?>.*?</style>|<script.*?>.*?</script>|<.*?>")
        .expect("static pattern")
});
static MATH: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?s)(\\[(\[])(.*?)(\\[)\]])").expect("static pattern"));

/// `None` when the template needs something the content does not have, or its
/// sections do not match.
pub(crate) fn render(format: &str, content: &Content) -> Option<String> {
    let legacy = format.trim_start().strip_prefix("{{=<% %>=}}");
    let format = legacy.map_or_else(
        || format.to_owned(),
        |rest| rest.replace("<%", "{{").replace("%>", "}}"),
    );
    let mut rest = format.as_str();
    let mut out = String::new();
    // Whether each open section is shown.
    let mut sections: Vec<bool> = Vec::new();
    loop {
        let shown = sections.iter().all(|shown| *shown);
        // Anki keeps comments as they are, audio included.
        let comment = rest.find("<!--");
        let Some(start) = rest.find("{{").or(comment) else {
            break;
        };
        let start = comment.map_or(start, |comment| comment.min(start));
        if shown {
            out.push_str(&rest[..start]);
        }
        rest = &rest[start..];
        if rest.starts_with("<!--") {
            let end = rest.find("-->").map_or(rest.len(), |end| end + 3);
            if shown {
                out.push_str(&rest[..end]);
            }
            rest = &rest[end..];
            continue;
        }
        let end = rest.find("}}")?;
        let tag = rest[2..end].trim_start_matches('{').trim();
        rest = &rest[end + 2..];
        match tag.chars().next() {
            Some('#') => sections.push(is_filled(tag[1..].trim(), content)?),
            Some('^') => sections.push(!is_filled(tag[1..].trim(), content)?),
            Some('/') => {
                sections.pop()?;
            }
            _ if shown => out.push_str(&replacement(tag, content)?),
            _ => {}
        }
    }
    out.push_str(rest);
    sections.is_empty().then_some(out)
}

fn is_filled(name: &str, content: &Content) -> Option<bool> {
    if let Some(value) = (content.field)(name) {
        return Some(!EMPTY_FIELD.is_match(value));
    }
    if let Some(number) = name.strip_prefix('c').and_then(|n| n.parse::<i64>().ok()) {
        return Some(number == content.ord + 1);
    }
    (content.special)(name, true).map(|value| !EMPTY_FIELD.is_match(&value))
}

fn replacement(tag: &str, content: &Content) -> Option<String> {
    let mut parts = tag.rsplit(':').map(str::trim);
    let name = parts.next().unwrap_or_default();
    let Some(value) = (content.field)(name) else {
        // Anki inserts the front as it is, whatever filters say.
        return (content.special)(name, false);
    };
    let filters: Vec<_> = parts.collect();
    if let Some(typed) = match filters[..] {
        ["cloze", "type"] => Some(format!("cloze:{name}")),
        ["nc", "type"] => Some(format!("nc:{name}")),
        _ => None,
    } {
        return Some((content.type_box)(&typed));
    }
    let mut text = value.to_owned();
    for filter in filters {
        text = match filter {
            "cloze" => reveal_cloze(&text, content, false),
            "cloze-only" => reveal_cloze(&text, content, true),
            "kana" => replace_readings(&text, "$2"),
            "kanji" => replace_readings(&text, "$1"),
            "furigana" => replace_readings(&text, "<ruby><rb>$1</rb><rt>$2</rt></ruby>"),
            "text" => strip_html(&text),
            "hint" => hint(&text, name),
            "type" => (content.type_box)(name),
            _ => match filter.strip_prefix("tts ") {
                Some(options) if !options.starts_with(' ') && !is_option(options) => {
                    format!("[anki:tts lang={options}]{text}[/anki:tts]")
                }
                // Anki leaves an unknown filter and those after it to add-ons.
                // Without one, the text stays as it is.
                _ => return Some(text),
            },
        };
    }
    Some(text)
}

/// Whether the first word sets an option, where Anki wants the language.
fn is_option(options: &str) -> bool {
    options.split(' ').next().is_some_and(|w| w.contains('='))
}

fn replace_readings(text: &str, shown: &str) -> String {
    READING
        .replace_all(&text.replace("&nbsp;", " "), |c: &Captures| {
            if c[2].starts_with("sound:") {
                return c[0].to_owned();
            }
            let mut out = String::new();
            c.expand(shown, &mut out);
            out
        })
        .into_owned()
}

fn strip_html(text: &str) -> String {
    let text = HTML.replace_all(text, "").replace("&nbsp;", " ");
    decode_entities(&text)
}

/// Anki's markup, with another ID: any that is unique per text will do.
fn hint(text: &str, name: &str) -> String {
    if text.trim().is_empty() {
        return String::new();
    }
    let digest = format!("{:x}", Sha256::digest(text.as_bytes()));
    let id = &digest[..16];
    format!(
        r##"
<a class=hint href="#"
onclick="this.style.display='none';
document.getElementById('hint{id}').style.display='block';
return false;" draggable=false>
{name}</a>
<div id="hint{id}" class=hint style="display: none">{text}</div>
"##
    )
}

fn encode_attribute(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            c if c.is_ascii_alphanumeric() || u32::from(c) > 255 => out.push(c),
            c => write!(out, "&#x{:X};", u32::from(c)).expect("writing to a string"),
        }
    }
    out
}

#[derive(Default)]
struct Cloze {
    active: bool,
    numbers: String,
    /// With the markup of the deletions inside.
    html: String,
    /// Without it, as `cloze-only` shows it.
    plain: String,
    /// What `cloze-only` shows of the active deletions inside this one.
    only: Vec<String>,
    hint: Option<String>,
}

impl Cloze {
    fn push(&mut self, text: &str) {
        self.html.push_str(text);
        self.plain.push_str(text);
    }
}

/// The text of a cloze card: a question shows the hints of its own deletions
/// instead of their content. `only` drops everything outside those deletions.
fn reveal_cloze(text: &str, content: &Content, only: bool) -> String {
    let number = (content.ord + 1).to_string();
    let mut open = vec![Cloze::default()];
    let push = |open: &mut Vec<Cloze>, part: &str| {
        let nested = open.len() > 1;
        let cloze = open.last_mut().expect("the outer text is never closed");
        match (&mut cloze.hint, part.split_once("::")) {
            (Some(hint), _) => hint.push_str(part),
            (None, Some((before, hint))) if nested => {
                cloze.push(before);
                cloze.hint = Some(hint.to_owned());
            }
            _ => cloze.push(part),
        }
    };
    let mut last = 0;
    for part in CLOZE_PART.captures_iter(text) {
        let whole = part.get(0).expect("group 0 always participates");
        push(&mut open, &text[last..whole.start()]);
        last = whole.end();
        if let Some(numbers) = part.get(1) {
            open.push(Cloze {
                active: numbers.as_str().split(',').any(|n| n == number),
                numbers: numbers.as_str().to_owned(),
                ..Cloze::default()
            });
        } else if open.len() == 1 {
            push(&mut open, "}}");
        } else {
            let cloze = open.pop().expect("more than one is open");
            let parent = open.last_mut().expect("the outer text is never closed");
            let numbers = &cloze.numbers;
            let shown = if cloze.active && content.question {
                let hint = cloze.hint.unwrap_or_else(|| "...".into());
                let hidden = encode_attribute(&cloze.html);
                parent.html.push_str(&format!(
                    r#"<span class="cloze" data-cloze="{hidden}" data-ordinal="{numbers}">[{hint}]</span>"#
                ));
                hint
            } else {
                let class = if cloze.active {
                    "cloze"
                } else {
                    "cloze-inactive"
                };
                parent.html.push_str(&format!(
                    r#"<span class="{class}" data-ordinal="{numbers}">{}</span>"#,
                    cloze.html
                ));
                cloze.plain
            };
            parent.plain.push_str(&shown);
            if cloze.active {
                parent.only.push(shown);
            }
            parent.only.extend(cloze.only);
        }
    }
    push(&mut open, &text[last..]);
    // Anki drops a deletion that is never closed.
    let outer = open.swap_remove(0);
    if only {
        return outer.only.join(", ");
    }
    // The markup would break formulas.
    MATH.replace_all(&outer.html, |math: &Captures| {
        format!("{}{}{}", &math[1], HTML.replace_all(&math[2], ""), &math[3])
    })
    .into_owned()
}
