import { soundLabel, soundsOn, type CardSide } from './cardSounds';
import type { AnkiCardInfo } from './types';

/** Base64 contents of a file in Anki's media folder; null when missing. */
type ReadMedia = (name: string) => Promise<string | null>;

const MIME: Record<string, string> = {
  avif: 'image/avif',
  bmp: 'image/bmp',
  gif: 'image/gif',
  ico: 'image/x-icon',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  png: 'image/png',
  svg: 'image/svg+xml',
  webp: 'image/webp',
};

// The production CSP is inherited anyway; this also covers the dev server.
const CSP =
  "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'";

// What Anki's own reviewer adds around a card, with its colors.
const BASE_CSS = `
  :root { color-scheme: light; }
  :root.night-mode { color-scheme: dark; }
  body.nightMode { background-color: #2c2c2c; color: #fcfcfc; }
  .nightMode a { color: #bfdbfe; }
  body { margin: 20px; overflow-wrap: break-word; }
  img { max-width: 100%; max-height: 95vh; }
  hr { height: 1px; border: 0; background: #ccc; margin: 1em; }
`;

/** A name in the media folder, or null for remote and embedded files. */
function mediaName(reference: string): string | null {
  if (/^([a-z][a-z\d+.-]*:|\/\/|#|$)/i.test(reference)) {
    return null;
  }
  try {
    return decodeURIComponent(reference);
  } catch {
    return reference;
  }
}

/**
 * The HTML document for one side of a card, as Anki renders it, with its media
 * embedded. It must be shown in a sandboxed frame: cards may come from shared
 * decks, so nothing in them may run or reach the app.
 */
export async function buildCardDocument(
  card: AnkiCardInfo,
  side: CardSide,
  dark: boolean,
  readMedia: ReadMedia
): Promise<string> {
  const embed = async (reference: string): Promise<string | null> => {
    const name = mediaName(reference.trim());
    const data = name && (await readMedia(name).catch(() => null));
    if (!data) {
      return null;
    }
    const type = MIME[name.split('.').pop()?.toLowerCase() ?? ''];
    return `data:${type ?? 'application/octet-stream'};base64,${data}`;
  };

  const sounds = soundsOn(card, side);
  const html = card[side]
    .replace(/\[anki:play:[qa]:\d+\]/g, mark =>
      soundLabel(
        sounds.findIndex(sound => sound.mark === mark),
        sounds.length
      )
    )
    // Anki puts a text box here, and the expected text on the answer side.
    .replace(/\[\[type:([^\]]+)\]\]/g, (_, target: string) => {
      const [field, ...filters] = target.split(':').reverse();
      return side === 'question' || filters.includes('cloze')
        ? ''
        : (card.fields[field]?.value ?? '');
    });
  // Parsing neither runs scripts nor loads files.
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  parsed.querySelectorAll('script').forEach(script => script.remove());

  // {{hint:Field}} opens with a script in Anki.
  parsed.querySelectorAll('a.hint + div.hint').forEach(content => {
    const details = parsed.createElement('details');
    const summary = parsed.createElement('summary');
    const link = content.previousElementSibling!;
    summary.textContent = link.textContent;
    details.append(summary, ...content.childNodes);
    content.replaceWith(details);
    link.remove();
  });

  if (/\\[([]/.test(parsed.body.textContent ?? '')) {
    // Large, and most cards have no formulas.
    try {
      const { typesetMath } = await import('./cardMath');
      typesetMath(parsed);
    } catch (err) {
      // The card can still be studied with the formulas' source.
      console.error('Formulas could not be rendered', err);
    }
  }

  for (const image of parsed.querySelectorAll('img[src]')) {
    const data = await embed(image.getAttribute('src')!);
    if (data) {
      image.setAttribute('src', data);
    }
  }
  for (const style of parsed.querySelectorAll('style')) {
    let css = style.textContent ?? '';
    const urls = css.matchAll(
      /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi
    );
    for (const [match, double, single, bare] of [...urls]) {
      const data = await embed(double ?? single ?? bare);
      if (data) {
        css = css.replaceAll(match, `url("${data}")`);
      }
    }
    style.textContent = css;
  }

  // Note types style their dark cards by these classes of Anki.
  const [page, body] = dark
    ? [' class="night-mode" data-bs-theme="dark"', ' nightMode night_mode']
    : ['', ''];
  return `<!doctype html><html${page}><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${CSP}">
<base target="_blank"><style>${BASE_CSS}</style>${parsed.head.innerHTML}</head>
<body class="card card${card.ord + 1}${body}"><div id="qa">${parsed.body.innerHTML}</div></body></html>`;
}
