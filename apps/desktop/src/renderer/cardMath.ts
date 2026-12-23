// MathJax 3, the version in Anki, rather than 4: it includes the whole font, so
// formulas need no further files, which neither the app nor a card may load.
import { browserAdaptor } from 'mathjax-full/js/adaptors/browserAdaptor.js';
import { RegisterHTMLHandler } from 'mathjax-full/js/handlers/html.js';
import { TeX } from 'mathjax-full/js/input/tex.js';
import { AllPackages } from 'mathjax-full/js/input/tex/AllPackages.js';
import { mathjax } from 'mathjax-full/js/mathjax.js';
import { SVG } from 'mathjax-full/js/output/svg.js';

RegisterHTMLHandler(browserAdaptor());

const EM = 16;
const canvas = document.createElement('canvas').getContext('2d');

/** Measures text without a font of its own, such as Japanese, off the page. */
class DetachedSVG extends SVG<HTMLElement, Text, Document> {
  override measureTextNode(node: HTMLElement) {
    const text = node.textContent ?? '';
    if (canvas) {
      canvas.font = `${EM}px ${node.getAttribute('font-family') ?? 'serif'}`;
    }
    const width = canvas?.measureText(text).width ?? text.length * EM;
    return { w: width / EM, h: 0.75, d: 0.2 };
  }
}

/** Replaces the formulas in a document that is not displayed. */
export function typesetMath(parsed: Document): void {
  // New for every card: definitions in one must not affect the next.
  const page = mathjax.document(parsed, {
    // Anki's own settings.
    InputJax: new TeX({
      packages: AllPackages.filter(name => name !== 'textmacros'),
      displayMath: [['\\[', '\\]']],
      processEscapes: false,
      processEnvironments: false,
      processRefs: false,
    }),
    OutputJax: new DetachedSVG({ fontCache: 'none' }),
  });
  page.findMath().compile();
  for (const item of page.math) {
    item.setMetrics(EM, EM / 2, 80 * EM, 1e6, 1);
  }
  page.typeset().updateDocument();
}
