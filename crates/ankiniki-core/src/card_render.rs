//! Renders both sides of a card without Anki, in the form AnkiConnect's
//! `cardsInfo` has: HTML after the note type's CSS, with audio as marks.

use indexmap::IndexMap;

use crate::archive::{Model, ModelKind};
use crate::card_sounds::{replace_audio, CardSounds};
use crate::template::{render, Content};

/// A card of a note, and what its template can refer to.
pub struct CardSource<'a> {
    pub model: &'a Model,
    pub fields: &'a IndexMap<String, String>,
    pub tags: &'a [String],
    pub deck_name: &'a str,
    pub ord: u64,
}

#[derive(Debug, Clone, PartialEq)]
pub struct CardHtml {
    pub question: String,
    pub answer: String,
    pub sounds: CardSounds,
}

/// `None` when the note type has no template for the card, or the template is
/// one that Anki refuses.
pub fn render_card(card: &CardSource) -> Option<CardHtml> {
    // Every card of a cloze note uses the only template.
    let position = match card.model.kind {
        ModelKind::Cloze => 0,
        ModelKind::Standard => usize::try_from(card.ord).ok()?,
    };
    let template = card.model.templates.get(position)?;
    let ord = i64::try_from(card.ord).ok()?;
    let side = |format: &str, front: Option<&str>| {
        render(
            format,
            &Content {
                field: &|name| card.fields.get(name).map(String::as_str),
                special: &|name, _| {
                    Some(match name {
                        "FrontSide" => front.unwrap_or_default().to_owned(),
                        "Tags" => card.tags.join(" "),
                        "Type" => card.model.name.clone(),
                        "Deck" => card.deck_name.to_owned(),
                        "Subdeck" => {
                            let last = card.deck_name.rsplit("::").next();
                            last.unwrap_or_default().to_owned()
                        }
                        "Card" => template.name.clone(),
                        "CardFlag" => "flag0".into(),
                        _ => return None,
                    })
                },
                ord,
                question: front.is_none(),
                type_box: &|typed| format!("[[type:{typed}]]"),
            },
        )
    };
    // The front's audio keeps its marks inside the answer.
    let (question, question_audio) = replace_audio(&side(&template.front, None)?, 'q');
    let (answer, answer_audio) = replace_audio(&side(&template.back, Some(&question))?, 'a');
    let page = |html: String| format!("<style>{}</style>{html}", card.model.css);
    Some(CardHtml {
        question: page(question),
        answer: page(answer),
        sounds: CardSounds {
            question: question_audio,
            answer: answer_audio,
        },
    })
}
