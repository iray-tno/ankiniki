import type { ExchangeModel } from './anki-exchange-archive';
import {
  parseContentMarkdown,
  type ContentBlockNode,
  type ContentInlineNode,
} from './content-markdown';
import {
  contentActivityKey,
  normalizeContentText,
  type AnyContentItem,
  type AnyContentPackage,
  type ContentActivity,
  type ContentFieldValue,
} from './content-package';

/** One practice of a lesson as an Anki note. */
export interface ContentNote {
  /** `packageId/itemId/activityId`: the first field, and the note's identity. */
  key: string;
  model: ExchangeModel;
  /** HTML in the order of the note type. */
  fields: Record<string, string>;
}

type ContentAsset = AnyContentPackage['assets'][number];

/** Questions, with their audio if they have any. */
export const CONTENT_MODEL: ExchangeModel = {
  name: 'Ankiniki Content v1',
  kind: 'standard',
  fields: ['ContentId', 'Front', 'Back'],
  templates: [
    {
      name: 'Practice',
      front: '{{Front}}',
      back: '{{FrontSide}}<hr id="answer">{{Back}}',
    },
  ],
  css: '.card { font-family: sans-serif; text-align: left; } .content-text { font: inherit; white-space: pre-wrap; } .metadata { font-size: .8em; opacity: .7; }',
};

const SPEAK_FRONT = `<div class="prompt">{{Prompt}}</div>
<p class="cue">🗣{{#Seconds}} {{Seconds}}s{{/Seconds}}</p>`;

const speakBack = (lang: string) => `<div class="prompt">{{Prompt}}</div>
<hr id="answer">
<div class="answer">{{Answer}}</div>
{{tts ${lang}:Answer}}
{{#Explanation}}<div class="explanation">{{Explanation}}</div>{{/Explanation}}
{{#Source}}<p class="source">{{Source}}</p>{{/Source}}`;

const SPEAK_CSS = `.card { font-family: sans-serif; font-size: 20px; line-height: 1.5; text-align: center; }
.content-text { margin: 0; font: inherit; white-space: pre-wrap; }
.cue, .source { font-size: .8em; opacity: .7; }
.answer { font-size: 1.3em; font-weight: 600; }
.explanation { margin-top: 1em; font-size: .9em; text-align: left; }`;

/**
 * Sentences to say. The language belongs to the note type, because Anki takes
 * the voice from the template.
 */
export function speakModel(lang: string): ExchangeModel {
  const ankiLang = lang.replace('-', '_');
  return {
    name: `Ankiniki Speak v1 (${ankiLang})`,
    kind: 'standard',
    fields: [
      'ContentId',
      'Prompt',
      'Answer',
      'Explanation',
      'Seconds',
      'Source',
    ],
    templates: [
      { name: 'Speak', front: SPEAK_FRONT, back: speakBack(ankiLang) },
    ],
    css: SPEAK_CSS,
  };
}

const AUDIO_EXTENSIONS: Record<ContentAsset['mediaType'], string> = {
  'audio/wav': 'wav',
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/ogg': 'ogg',
};

/** Named by content, so that lessons never replace each other's files. */
export const contentMediaName = (asset: ContentAsset) =>
  `ankiniki-${asset.sha256}.${AUDIO_EXTENSIONS[asset.mediaType]}`;

const audioOf = (activity: ContentActivity): string[] =>
  activity.kind === 'audio-response'
    ? [activity.promptAudioId, activity.answerAudioId ?? []].flat()
    : [];

/** The audio files that the notes of a lesson play. */
export function usedContentAssets(content: AnyContentPackage): ContentAsset[] {
  const used = new Set(
    content.items.flatMap(item => item.activities.flatMap(audioOf))
  );
  return content.assets.filter(asset => used.has(asset.assetId));
}

const TEXT_ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
  '[': '&#91;',
  ']': '&#93;',
};

/** Escapes text, field separators and Anki's own square-bracket directives. */
function escapeText(value: string): string {
  return [...value]
    .map(char => {
      const code = char.charCodeAt(0);
      return (
        TEXT_ESCAPES[char] ??
        ((code < 32 && !['\n', '\r', '\t'].includes(char)) || code === 127
          ? `&#${code};`
          : char)
      );
    })
    .join('');
}

function renderInlineNodes(nodes: ContentInlineNode[]): string {
  return nodes
    .map(node => {
      switch (node.type) {
        case 'text':
          return escapeText(node.value);
        case 'strong':
          return `<strong>${renderInlineNodes(node.children)}</strong>`;
        case 'emphasis':
          return `<em>${renderInlineNodes(node.children)}</em>`;
        case 'code':
          return `<code class="content-inline-code">${escapeText(node.value)}</code>`;
        case 'link':
          return `<a href="${escapeText(node.href)}">${renderInlineNodes(node.label)}</a>`;
        case 'lineBreak':
          return '<br>';
      }
    })
    .join('');
}

function renderBlockNodes(blocks: ContentBlockNode[]): string {
  return blocks
    .map(block => {
      switch (block.type) {
        case 'paragraph':
          return `<p>${renderInlineNodes(block.children)}</p>`;
        case 'list': {
          const tag = block.ordered ? 'ol' : 'ul';
          const items = block.items
            .map(item => `<li>${renderInlineNodes(item)}</li>`)
            .join('');
          return `<${tag}>${items}</${tag}>`;
        }
        case 'codeBlock': {
          const classAttr = block.language
            ? ` class="language-${escapeText(block.language)}"`
            : '';
          return `<pre class="content-text"><code${classAttr}>${escapeText(block.code)}</code></pre>`;
        }
      }
    })
    .join('');
}

function renderBody(value: ContentFieldValue): string {
  const normalized = normalizeContentText(value);
  if (normalized.format === 'plain') {
    return `<pre class="content-text">${escapeText(normalized.text)}</pre>`;
  }
  return `<div class="content-rich">${renderBlockNodes(parseContentMarkdown(normalized.text))}</div>`;
}

const renderLink = (url: string) =>
  `<a href="${escapeText(url)}">${escapeText(url)}</a>`;

function questionFields(
  content: AnyContentPackage,
  item: AnyContentItem,
  activity: Exclude<ContentActivity, { kind: 'speak' }>
) {
  let front = renderBody(item.prompt);
  let back = renderBody(item.answer);
  if (activity.kind === 'audio-response') {
    const assets = new Map(content.assets.map(asset => [asset.assetId, asset]));
    const sound = (assetId: string) =>
      `[sound:${contentMediaName(assets.get(assetId)!)}]`;
    front += sound(activity.promptAudioId);
    if (activity.answerAudioId) {
      back += sound(activity.answerAudioId);
    }
    front += `<p class="metadata">Response window: ${activity.responseSeconds}s (self-paced)</p>`;
    const used = new Set(audioOf(activity));
    for (const asset of content.assets) {
      if (used.has(asset.assetId) && asset.license) {
        back += `<p class="metadata">Audio ${escapeText(asset.assetId)}: ${escapeText(asset.license)}</p>`;
      }
    }
  }
  if (item.explanation) {
    back += renderBody(item.explanation);
  }
  const attribution = [
    content.title,
    content.packageId,
    `revision ${content.revision}`,
    content.license,
  ]
    .filter(Boolean)
    .join(' · ');
  back += `<p class="metadata">${escapeText(attribution)}</p>`;
  if (item.sourceUrl) {
    back += `<p>${renderLink(item.sourceUrl)}</p>`;
  }
  return { Front: front, Back: back };
}

function speakFields(
  content: AnyContentPackage,
  item: AnyContentItem,
  activity: Extract<ContentActivity, { kind: 'speak' }>
) {
  // Without the revision: a lesson that grows every day would change every
  // note every day.
  const source = [
    ...(content.license
      ? [escapeText(`${content.title} · ${content.license}`)]
      : []),
    ...(item.sourceUrl ? [renderLink(item.sourceUrl)] : []),
  ];
  return {
    Prompt: renderBody(item.prompt),
    Answer: renderBody(item.answer),
    Explanation: item.explanation ? renderBody(item.explanation) : '',
    Seconds: activity.responseSeconds > 0 ? `${activity.responseSeconds}` : '',
    Source: source.join('<br>'),
  };
}

/** The notes of a lesson, one per practice, in its order. */
export function contentNotes(content: AnyContentPackage): ContentNote[] {
  return content.items.flatMap(item =>
    item.activities.map(activity => {
      const key = contentActivityKey(
        content.packageId,
        item.itemId,
        activity.activityId
      );
      const [model, fields] =
        activity.kind === 'speak'
          ? [speakModel(activity.lang), speakFields(content, item, activity)]
          : [CONTENT_MODEL, questionFields(content, item, activity)];
      return { key, model, fields: { ContentId: key, ...fields } };
    })
  );
}
