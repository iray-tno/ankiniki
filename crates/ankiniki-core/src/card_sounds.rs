//! Which file or speech each audio mark of a rendered card stands for.
//!
//! Anki replaces audio with numbered marks such as `[anki:play:q:0]`, and
//! AnkiConnect returns the marks without what they play. The numbers follow the text,
//! so rendering the template again lists the audio in order.
//! The expected results in the tests are what Anki 26.09 produced.

use std::sync::LazyLock;

use indexmap::IndexMap;
use regex::{Captures, Regex};
use serde::{Deserialize, Serialize};

use crate::import_plan::ModelDefinition;
use crate::media_refs::decode_entities;
use crate::template::{render, Content};

/// What `[anki:play:q:N]` and `[anki:play:a:N]` play, by number. `None` depends
/// on something unknown here. A side is empty when its audio is not known for
/// certain.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct CardSounds {
    pub question: Vec<Option<Sound>>,
    pub answer: Vec<Option<Sound>>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(untagged)]
pub enum Sound {
    /// A name in the media folder.
    File(String),
    Speech(Speech),
}

/// Text-to-speech, as the template asks for it.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Speech {
    /// Still HTML: the reader decides what of it is spoken.
    pub html: String,
    /// As in Anki, e.g. `en_US`.
    pub lang: String,
    pub speed: f32,
    /// Preferred voices, by Anki's names, e.g. `Apple_Samantha`.
    pub voices: Vec<String>,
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
    Regex::new(r"(?s)\[sound:([^\]]+)\]|\[anki:tts(\s[^\]]*)\](.*?)\[/anki:tts\]")
        .expect("static pattern")
});
static TTS_OPTION: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r#"(\w+)=(?:"([^"]*)"|(\S*))"#).expect("static pattern"));
/// Stands for content that is not known, so that nothing wrong is played.
const UNKNOWN: char = '\u{0}';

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
        render_known(format, card, question)
            .map(|text| audio_in(&text))
            .filter(|sounds| sounds.len() == marks)
            .unwrap_or_default()
    };
    template.map_or_else(CardSounds::default, |t| CardSounds {
        question: side(&t.qfmt, true),
        answer: side(&t.afmt, false),
    })
}

/// The side's text as far as it is known here. `None` when the template needs
/// something unknown.
fn render_known(format: &str, card: &RenderedCard, question: bool) -> Option<String> {
    let special = |name: &str, section: bool| match name {
        "Type" | "Deck" | "Subdeck" | "Card" => Some(UNKNOWN.to_string()),
        // The front's audio keeps its own marks, and the rest has no audio.
        // Their text only matters when it is spoken.
        "FrontSide" | "Tags" | "CardFlag" if !section => Some(UNKNOWN.to_string()),
        _ => None,
    };
    let content = Content {
        field: &|name| card.fields.get(name).map(|field| field.value.as_str()),
        special: &special,
        ord: card.ord,
        question,
        type_box: &|_| UNKNOWN.to_string(),
    };
    render(format, &content)
}

/// Replaces the audio of a rendered side with Anki's numbered marks.
pub(crate) fn replace_audio(html: &str, side: char) -> (String, Vec<Option<Sound>>) {
    let mut sounds = Vec::new();
    let marked = AUDIO.replace_all(html, |c: &Captures| {
        let found = audio_in(&c[0]);
        if found.is_empty() {
            return c[0].to_owned();
        }
        sounds.extend(found);
        format!("[anki:play:{side}:{}]", sounds.len() - 1)
    });
    (marked.into_owned(), sounds)
}

fn audio_in(text: &str) -> Vec<Option<Sound>> {
    AUDIO
        .captures_iter(text)
        .filter_map(|c| {
            let sound = match c.get(1) {
                Some(name) => Sound::File(decode_entities(name.as_str())),
                // Without a language, Anki shows an error instead of a mark.
                None => Sound::Speech(speech(&c[2], &c[3])?),
            };
            Some((!c[0].contains(UNKNOWN)).then_some(sound))
        })
        .collect()
}

fn speech(options: &str, html: &str) -> Option<Speech> {
    let option = |name: &str| {
        TTS_OPTION
            .captures_iter(options)
            .find(|c| &c[1] == name)
            .and_then(|c| c.get(2).or(c.get(3)))
            .map(|value| value.as_str())
    };
    Some(Speech {
        html: html.to_owned(),
        lang: option("lang").filter(|lang| !lang.is_empty())?.to_owned(),
        speed: option("speed").and_then(|s| s.parse().ok()).unwrap_or(1.0),
        voices: option("voices")
            .unwrap_or_default()
            .split(',')
            .filter(|voice| !voice.is_empty())
            .map(str::to_owned)
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::import_plan::TemplateDefinition;
    use serde_json::json;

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

    /// Speech without the markup of filters, which is not spoken.
    fn names(sounds: &[Option<Sound>]) -> Vec<String> {
        let markup = Regex::new(r"</?(?:a|div|span|ruby|rb|rt)\b[^>]*>").unwrap();
        sounds
            .iter()
            .map(|sound| match sound {
                Some(Sound::File(name)) => name.clone(),
                Some(Sound::Speech(speech)) => {
                    let text = markup.replace_all(&speech.html, "");
                    text.trim().replace('\n', " ")
                }
                None => "?".into(),
            })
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
                &[FRONT, "b.mp3", "c.mp3"],
                &["b.mp3", "c.mp3", "hi"],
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
    fn reads_the_speech_options() {
        let back = [("Back", "x")];
        let speech = |template: &str| {
            let found = sounds(0, [template, ""], &back, 0, [1, 0]);
            json!(found.question)
        };
        let found = |lang: &str, speed: f32, voices: &[&str]| json!([{ "html": "x", "lang": lang, "speed": speed, "voices": voices }]);
        assert_eq!(
            speech("{{tts ja_JP voices=Apple_Otoya,MS_Haruka speed=0.5:Back}}"),
            found("ja_JP", 0.5, &["Apple_Otoya", "MS_Haruka"])
        );
        assert_eq!(
            speech("[anki:tts lang=\"en_US\"\nvoices=\"A B\" speed=abc x=y]x[/anki:tts]"),
            found("en_US", 1.0, &["A B"])
        );
        // Anki makes no audio of these.
        for template in [
            "[anki:tts]x[/anki:tts]",
            "{{tts:Back}}",
            "{{tts  en_US:Back}}",
            "{{tts speed=2 en_US:Back}}",
        ] {
            check(0, [template, ""], &back, 0, [&[], &[]]);
        }
    }

    #[test]
    fn speaks_what_the_filters_leave() {
        let fields = [
            ("Front", "x"),
            (
                "Back",
                "<b>食[た]</b>べる&nbsp;物[もの;x] a b[c] &nbsp;車[くるま] [z] 円[]",
            ),
        ];
        check(
            0,
            [
                "{{tts ja:kana:Back}}{{tts ja:kanji:Back}}",
                "{{tts ja:furigana:Back}}{{tts ja:text:Front}}{{tts ja:other:Back}}",
            ],
            &fields,
            0,
            [
                &[
                    "<b>た</b>べるもの;x ac くるま [z] 円[]",
                    "<b>食</b>べる物 ab 車 [z] 円[]",
                ],
                &["<b>食た</b>べる物もの;x abc 車くるま [z] 円[]", "x"],
            ],
        );
        // Only the parts Anki fills in are unknown, not the speech beside them.
        check(
            0,
            [
                "{{tts ja:hint:Front}}{{tts ja:Front}}",
                "[anki:tts lang=ja]{{Front}} {{Deck}}[/anki:tts]{{tts ja:type:Front}}",
            ],
            &fields,
            0,
            [&["Front x", "x"], &["?", "?"]],
        );
    }

    #[test]
    fn speaks_clozes_as_anki_does() {
        let text = "{{c1::one::hint}} {{c2::two}} {{c1::three}} {{c1::n {{c2::in}} m}} {{c2::o {{c1::p}} {{c1::q}}}} {{c1::e::}} {{c1::a {{c1::b}}}}";
        let fields = [("Text", text)];
        let plain = ["{{tts en_US:cloze:Text}}"; 2];
        let all = "one two three n in m o p q e a b";
        for (ord, question) in [
            (0, "[hint] two [...] [...] o [...] [...] [] [...]"),
            (1, "one [...] three n [...] m [...] e a b"),
        ] {
            check(1, plain, &fields, ord, [&[question], &[all]]);
        }
        let only = ["{{tts en_US:cloze-only:Text}}"; 2];
        for (ord, question, answer) in [
            (
                0,
                "hint, ..., ..., ..., ..., , ..., ...",
                "one, three, n in m, p, q, e, a b, b",
            ),
            (1, "..., ..., ...", "two, in, o p q"),
        ] {
            check(1, only, &fields, ord, [&[question], &[answer]]);
        }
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
