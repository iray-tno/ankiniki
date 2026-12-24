//! Which file each audio mark of a rendered card stands for.
//!
//! Anki replaces audio with numbered marks such as `[anki:play:q:0]`, and
//! AnkiConnect returns the marks without the files. The numbers follow the text,
//! so this repeats just enough of Anki's rendering to list the audio in order.
//! The expected results in the tests are what Anki 26.09 produced.

use std::sync::LazyLock;

use indexmap::IndexMap;
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};

use crate::import_plan::ModelDefinition;
use crate::media_refs::decode_entities;

/// The files behind `[anki:play:q:N]` and `[anki:play:a:N]`, by number. `None`
/// is text-to-speech. A side is empty when its files are not known for certain.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct CardSounds {
    pub question: Vec<Option<String>>,
    pub answer: Vec<Option<String>>,
}

/// The parts of a `cardsInfo` entry needed here.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenderedCard {
    pub card_id: i64,
    pub ord: i64,
    pub model_name: String,
    pub deck_name: String,
    pub fields: IndexMap<String, FieldValue>,
    pub question: String,
    pub answer: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct FieldValue {
    pub value: String,
}

impl RenderedCard {
    pub fn has_sounds(&self) -> bool {
        PLAY_MARK.is_match(&self.question) || PLAY_MARK.is_match(&self.answer)
    }
}

static PLAY_MARK: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\[anki:play:([qa]):(\d+)\]").expect("static pattern"));
static AUDIO: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?s)\[sound:([^\]]+)\]|\[anki:tts[ \]].*?\[/anki:tts\]").expect("static pattern")
});
static EMPTY_FIELD: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(?:\s|</?(?:br|div) ?/?>)*$").expect("static pattern"));
static CLOZE_PART: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\{\{c(\d+(?:,\d+)*)::|\}\}").expect("static pattern"));

pub fn card_sounds(card: &RenderedCard, model: &ModelDefinition) -> CardSounds {
    // Every card of a cloze note uses the only template.
    let template = if model.kind == 1 {
        model.tmpls.first()
    } else {
        model.tmpls.iter().find(|t| t.ord == card.ord)
    };
    let side = |format: &str, question: bool| {
        let (html, mark) = if question {
            (&card.question, "q")
        } else {
            (&card.answer, "a")
        };
        let marks = PLAY_MARK
            .captures_iter(html)
            .filter(|c| &c[1] == mark)
            .filter_map(|c| c[2].parse::<usize>().ok())
            .max()
            .map_or(0, |last| last + 1);
        // A different count means this did not follow what Anki did.
        render(format, card, question)
            .map(|text| audio_in(&text))
            .filter(|sounds| sounds.len() == marks)
            .unwrap_or_default()
    };
    template.map_or_else(CardSounds::default, |t| CardSounds {
        question: side(&t.qfmt, true),
        answer: side(&t.afmt, false),
    })
}

fn audio_in(text: &str) -> Vec<Option<String>> {
    AUDIO
        .captures_iter(text)
        .map(|c| c.get(1).map(|name| decode_entities(name.as_str())))
        .collect()
}

/// The template's text with its audio in Anki's order; other content is only
/// approximate. `None` when the template needs something unknown.
fn render(format: &str, card: &RenderedCard, question: bool) -> Option<String> {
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
            Some('#') => sections.push(is_filled(tag[1..].trim(), card)?),
            Some('^') => sections.push(!is_filled(tag[1..].trim(), card)?),
            Some('/') => {
                sections.pop()?;
            }
            _ if shown => out.push_str(&replacement(tag, card, question)?),
            _ => {}
        }
    }
    out.push_str(rest);
    Some(out)
}

fn is_filled(name: &str, card: &RenderedCard) -> Option<bool> {
    if let Some(field) = card.fields.get(name) {
        return Some(!EMPTY_FIELD.is_match(&field.value));
    }
    if let Some(number) = name.strip_prefix('c').and_then(|n| n.parse::<i64>().ok()) {
        return Some(number == card.ord + 1);
    }
    matches!(name, "Type" | "Deck" | "Subdeck" | "Card").then_some(true)
}

fn replacement(tag: &str, card: &RenderedCard, question: bool) -> Option<String> {
    let mut parts = tag.rsplit(':').map(str::trim);
    let name = parts.next().unwrap_or_default();
    let Some(field) = card.fields.get(name) else {
        // The front's audio keeps its own marks, and the rest has no audio.
        let known = [
            "FrontSide",
            "Tags",
            "Type",
            "Deck",
            "Subdeck",
            "Card",
            "CardFlag",
        ];
        return known.contains(&name).then(String::new);
    };
    let mut text = field.value.clone();
    for filter in parts {
        text = match filter {
            "cloze" => reveal_cloze(&text, card.ord, question, false),
            "cloze-only" => reveal_cloze(&text, card.ord, question, true),
            "type" => String::new(),
            _ if filter.starts_with("tts ") => format!("[anki:tts]{text}[/anki:tts]"),
            // The other built-in filters, and unknown ones, keep the audio.
            _ => text,
        };
    }
    Some(text)
}

struct Cloze {
    active: bool,
    text: String,
    /// What `cloze-only` shows of the deletions inside this one.
    only: String,
    hint: Option<String>,
}

/// The text of a cloze card: a question shows the hints of its own deletions
/// instead of their content. `only` drops everything outside those deletions.
fn reveal_cloze(text: &str, ord: i64, question: bool, only: bool) -> String {
    let number = (ord + 1).to_string();
    let mut open = vec![Cloze {
        active: false,
        text: String::new(),
        only: String::new(),
        hint: None,
    }];
    let push = |open: &mut Vec<Cloze>, part: &str| {
        let nested = open.len() > 1;
        let cloze = open.last_mut().expect("the outer text is never closed");
        match (&mut cloze.hint, part.split_once("::")) {
            (Some(hint), _) => hint.push_str(part),
            (None, Some((before, hint))) if nested => {
                cloze.text.push_str(before);
                cloze.hint = Some(hint.to_owned());
            }
            _ => cloze.text.push_str(part),
        }
    };
    let mut last = 0;
    let parts: Vec<Captures> = CLOZE_PART.captures_iter(text).collect();
    for part in parts {
        let whole = part.get(0).expect("group 0 always participates");
        push(&mut open, &text[last..whole.start()]);
        last = whole.end();
        if let Some(numbers) = part.get(1) {
            open.push(Cloze {
                active: numbers.as_str().split(',').any(|n| n == number),
                text: String::new(),
                only: String::new(),
                hint: None,
            });
        } else if open.len() == 1 {
            push(&mut open, "}}");
        } else {
            let cloze = open.pop().expect("more than one is open");
            let shown = if cloze.active && question {
                cloze.hint.unwrap_or_default()
            } else {
                cloze.text
            };
            let parent = open.last_mut().expect("the outer text is never closed");
            parent
                .only
                .push_str(if cloze.active { &shown } else { &cloze.only });
            parent.text.push_str(&shown);
        }
    }
    push(&mut open, &text[last..]);
    // Anki drops a deletion that is never closed.
    let outer = open.swap_remove(0);
    if only {
        outer.only
    } else {
        outer.text
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import_plan::TemplateDefinition;

    const FRONT: &str = "f[sound:a &amp; b.mp3]";
    const BACK: &str = "[sound:b.mp3]x[sound:c.mp3]";
    const CLOZE: &str = "{{c1::one[sound:1.mp3]}} {{c2::two[sound:2.mp3]::h[sound:h.mp3]}} [sound:o.mp3] {{c1::n {{c2::in[sound:in.mp3]}}}}";

    /// `marks` are the numbers of question and answer marks Anki rendered.
    fn sounds(
        kind: i64,
        [qfmt, afmt]: [&str; 2],
        fields: &[(&str, &str)],
        ord: i64,
        marks: [usize; 2],
    ) -> CardSounds {
        let html = |side: &str, count| -> String {
            (0..count)
                .map(|n| format!("[anki:play:{side}:{n}]"))
                .collect()
        };
        let card = RenderedCard {
            card_id: 1,
            ord,
            model_name: "M".into(),
            deck_name: "D".into(),
            fields: fields
                .iter()
                .map(|(name, value)| {
                    let value = (*value).to_owned();
                    ((*name).to_owned(), FieldValue { value })
                })
                .collect(),
            question: html("q", marks[0]),
            answer: html("a", marks[1]),
        };
        let model = ModelDefinition {
            name: "M".into(),
            kind,
            flds: vec![],
            tmpls: vec![TemplateDefinition {
                name: "Card 1".into(),
                ord: 0,
                qfmt: qfmt.into(),
                afmt: afmt.into(),
            }],
            css: String::new(),
        };
        card_sounds(&card, &model)
    }

    fn names(sounds: &[Option<String>]) -> Vec<&str> {
        sounds
            .iter()
            .map(|s| s.as_deref().unwrap_or("TTS"))
            .collect()
    }

    fn check(
        kind: i64,
        templates: [&str; 2],
        fields: &[(&str, &str)],
        ord: i64,
        expected: [&[&str]; 2],
    ) {
        let marks = expected.map(<[&str]>::len);
        let found = sounds(kind, templates, fields, ord, marks);
        assert_eq!(names(&found.question), expected[0], "{templates:?} {ord}");
        assert_eq!(names(&found.answer), expected[1], "{templates:?} {ord}");
    }

    #[test]
    fn lists_audio_as_anki_numbers_it() {
        let fields = [("Front", FRONT), ("Back", BACK)];
        let ab = "a & b.mp3";
        let cases: [([&str; 2], &[&str], &[&str]); 8] = [
            (
                ["{{Front}}", "{{FrontSide}}<hr>{{Back}}"],
                &[ab],
                &["b.mp3", "c.mp3"],
            ),
            (
                ["{{Front}}{{Back}}", "{{Front}}<hr>{{Back}}"],
                &[ab, "b.mp3", "c.mp3"],
                &[ab, "b.mp3", "c.mp3"],
            ),
            (
                [
                    "{{text:Front}}|{{hint:Back}}|{{type:Front}}|{{kana:Front}}|{{unknown:Back}}",
                    "{{FrontSide}}{{type:Front}}{{furigana:Back}}",
                ],
                &[ab, "b.mp3", "c.mp3", ab, "b.mp3", "c.mp3"],
                &["b.mp3", "c.mp3"],
            ),
            (
                [
                    "{{Front}}{{#Back}}[sound:t.mp3]{{Back}}{{/Back}}{{^Back}}[sound:no.mp3]{{/Back}}<!-- {{Back}} [sound:cm.mp3] -->",
                    "{{Back}}",
                ],
                &[ab, "t.mp3", "b.mp3", "c.mp3", "cm.mp3"],
                &["b.mp3", "c.mp3"],
            ),
            (
                [
                    "{{tts en_US:Front}}{{Back}}",
                    "{{Back}}[anki:tts lang=en_US]hi[/anki:tts]",
                ],
                &["TTS", "b.mp3", "c.mp3"],
                &["b.mp3", "c.mp3", "TTS"],
            ),
            (
                [
                    "<a title='{{Front}}'>{{Front}}</a>{{Tags}}{{ Front }}",
                    "{{Back}}",
                ],
                &[ab, ab, ab],
                &["b.mp3", "c.mp3"],
            ),
            (
                ["{{=<% %>=}}<%Front%>", "{{Back}}"],
                &[ab],
                &["b.mp3", "c.mp3"],
            ),
            (
                [
                    "{{Front}}{{#Back}}{{#Front}}[sound:n.mp3]{{/Front}}{{/Back}}",
                    "{{FrontSide}}{{FrontSide}}[sound:z.mp3]",
                ],
                &[ab, "n.mp3"],
                &["z.mp3"],
            ),
        ];
        for (templates, question, answer) in cases {
            check(0, templates, &fields, 0, [question, answer]);
        }
        check(
            0,
            [
                "{{#Back}}[sound:t.mp3]{{/Back}}{{^Back}}[sound:empty.mp3]{{/Back}}",
                "{{Back}}",
            ],
            &[("Back", " <br>")],
            0,
            [&["empty.mp3"], &[]],
        );
        check(
            0,
            ["{{Front}}", "{{Back}}"],
            &[
                (
                    "Front",
                    "[sound:]{{Back}}[sound:x] [sound:a\nb.mp3] [Sound:q.mp3]",
                ),
                ("Back", "[sound:b%20c.mp3]"),
            ],
            0,
            [&["x", "a\nb.mp3"], &["b%20c.mp3"]],
        );
    }

    #[test]
    fn hides_the_audio_of_the_asked_deletions() {
        let fields = [("Text", CLOZE)];
        let plain = ["{{cloze:Text}}", "{{cloze:Text}}"];
        let all: &[&str] = &["1.mp3", "2.mp3", "o.mp3", "in.mp3"];
        check(1, plain, &fields, 0, [&["2.mp3", "o.mp3"], all]);
        check(1, plain, &fields, 1, [&["1.mp3", "h.mp3", "o.mp3"], all]);

        let only = [
            "{{cloze-only:Text}}{{#c1}}[sound:c1.mp3]{{/c1}}",
            "{{cloze-only:Text}}",
        ];
        check(1, only, &fields, 0, [&["c1.mp3"], &["1.mp3", "in.mp3"]]);
        check(1, only, &fields, 1, [&["h.mp3"], &["2.mp3", "in.mp3"]]);

        let fields = [(
            "Text",
            "{{c1,2::a[sound:a.mp3]}} {{c2::b[sound:b.mp3]}} {{c3::}} {{c1::x::[sound:only.mp3]}} {{c1::broken",
        )];
        let answer: &[&str] = &["a.mp3", "b.mp3"];
        check(1, plain, &fields, 0, [&["b.mp3", "only.mp3"], answer]);
        check(1, plain, &fields, 1, [&[], answer]);
        check(1, plain, &fields, 2, [answer, answer]);
    }

    #[test]
    fn leaves_uncertain_audio_out() {
        let fields = [("Front", FRONT), ("Back", BACK)];
        // Another count than Anki's, on one side only.
        let found = sounds(0, ["{{Front}}", "{{Back}}"], &fields, 0, [2, 2]);
        assert_eq!(names(&found.question), [""; 0]);
        assert_eq!(names(&found.answer), ["b.mp3", "c.mp3"]);
        // Unknown names and an unclosed tag.
        for template in [
            "{{Gone}}{{Front}}",
            "{{#Tags}}{{Front}}{{/Tags}}",
            "{{Front}}{{Ba",
        ] {
            let found = sounds(0, [template, ""], &fields, 0, [1, 0]);
            assert_eq!(found, CardSounds::default(), "{template}");
        }
        // No such template.
        let found = sounds(0, ["{{Front}}", "{{Back}}"], &fields, 1, [1, 2]);
        assert_eq!(found, CardSounds::default());
    }
}
