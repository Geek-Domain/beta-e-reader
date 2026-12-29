import { createRejectFilter } from '@/utils/node';
import { isMutedRubyNode } from '@/utils/ruby';

export interface TTSNodeFilterOptions {
  skipUrlFootnotes?: boolean;
  skipRunningHeaders?: boolean;
}

export type TTSNodeFilter = ((node: Node) => number) & {
  skipRunningHeaders?: boolean;
};

const isSemanticHeaderOrFooter = (el: HTMLElement): boolean => {
  if (el.querySelector('h1, h2, h3, h4, h5, h6, [role="heading"], blockquote')) return true;
  const paragraphs = el.querySelectorAll('p');
  if (paragraphs.length >= 2) return true;
  for (const p of paragraphs) {
    if ((p.textContent ?? '').trim().length > 120) return true;
  }
  return false;
};

// Node filter shared by the live TTS instance and the timeline enumeration —
// the two MUST segment identically or timeline sentences drift from marks.
export const createTTSNodeFilter = (options: TTSNodeFilterOptions = {}): TTSNodeFilter => {
  const skipUrlFootnotes = options.skipUrlFootnotes !== false;
  const skipRunningHeaders = options.skipRunningHeaders !== false;
  const reject = createRejectFilter({
    tags: ['canvas', 'br'],
    // Footnotes/endnotes, page numbers, and running headers/footers should be
    // skipped in TTS even when loaded off-screen without layout styles.
    classes: [
      'annotationLayer',
      'epubtype-footnote',
      'duokan-footnote-content',
      'duokan-footnote-item',
      'footnote-ref',
      'footnote-backref',
      'footnotes',
      'footnote',
      'endnotes',
      'endnote',
      'md-footnotes',
      'noteref',
      'endnote-ref',
      ...(skipRunningHeaders
        ? [
            'page-number',
            'pagenum',
            'running-header',
            'running-footer',
            'page-header',
            'page-footer',
          ]
        : []),
    ],
    attributeTokens: [
      {
        tag: 'aside',
        attribute: 'epub:type',
        tokens: ['footnote', 'endnote', 'note', 'rearnote'],
      },
      {
        attribute: 'epub:type',
        tokens: skipRunningHeaders
          ? ['footnotes', 'endnotes', 'rearnotes', 'pagebreak', 'backlink']
          : ['footnotes', 'endnotes', 'rearnotes', 'backlink'],
      },
      {
        tag: 'a',
        attribute: 'epub:type',
        tokens: ['noteref'],
      },
      {
        attribute: 'role',
        tokens: skipRunningHeaders
          ? [
              'doc-noteref',
              'doc-footnote',
              'doc-endnote',
              'doc-endnotes',
              'doc-pagebreak',
              'doc-pageheader',
              'doc-pagefooter',
              'doc-backlink',
            ]
          : ['doc-noteref', 'doc-footnote', 'doc-endnote', 'doc-endnotes', 'doc-backlink'],
      },
      {
        attribute: 'aria-hidden',
        tokens: ['true'],
      },
    ],
    // Note markers: a linked one, a bare superscript such as <sup>17</sup>
    // (#6790), or a bare website URL link in a note. A superscript with letters (1<sup>st</sup>) is still read.
    contents: [
      { tag: 'a', content: /^\s*[\[\(]?(?:fn\.?\s*)?[\*\d†‡§]+[a-z]?[\)\]]?\s*$/i },
      ...(skipUrlFootnotes ? [{ tag: 'a', content: /^\s*(?:https?:\/\/|www\.)\S+\s*$/i }] : []),
    ],
  });
  // Ruby is decided per base-run/reading pair rather than by tag name: a kana
  // <rt> is spoken in place of the kanji it annotates, anything else keeps the
  // pre-#5539 behaviour of speaking the base and dropping the annotation.
  const filter: TTSNodeFilter = (node: Node): number => {
    if (isMutedRubyNode(node)) return NodeFilter.FILTER_REJECT;
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if (
        skipRunningHeaders &&
        (el.localName === 'header' || el.localName === 'footer') &&
        el.getRootNode?.()?.nodeType !== Node.DOCUMENT_FRAGMENT_NODE &&
        !isSemanticHeaderOrFooter(el)
      ) {
        return NodeFilter.FILTER_REJECT;
      }
      if (
        (el.localName === 'sup' ||
          (el.localName === 'span' &&
            (el.style?.verticalAlign === 'super' ||
              el.matches('.sup,.superscript,.footnote-marker')))) &&
        /^\s*[\[(]?[\d⁰¹²³⁴⁵⁶⁷⁸⁹*†‡§]+(?:\s*[,–-]\s*\d+)*[\])]?[\s]*$/.test(el.textContent ?? '')
      ) {
        const before = el.previousSibling?.textContent || '';
        if (
          !el.closest('math, .math, .katex, [role="math"]') &&
          !/(?:\b(?:[a-zA-Z]|cm|km|mm|ft|in|mol|sin|cos|log|tan)|\d|\))$/.test(before)
        )
          return NodeFilter.FILTER_REJECT;
      }
    }
    return reject(node);
  };
  filter.skipRunningHeaders = skipRunningHeaders;
  return filter;
};
