import { getEffectiveOcrText, getOcrPage, isImageOnlyPage } from '@/services/ocr/localOcr';
import type { BookDoc } from '@/libs/document';

export interface PdfReflowSpan {
  text: string;
  top?: number;
  left?: number;
  width?: number;
  fontSize?: number;
}

export interface PdfReflowBlock {
  kind: 'heading' | 'paragraph';
  text: string;
}

export interface PdfReflowPage {
  pageIndex: number;
  blocks: PdfReflowBlock[];
  source: 'textLayer' | 'ocr' | 'empty';
  rawCharCount: number;
}

interface ReflowLine {
  text: string;
  top: number;
  left: number;
  right: number;
  fontSize: number;
  column: 0 | 1;
}

const MAX_CACHE_BOOKS = 6;
const MAX_CACHE_PAGES_PER_BOOK = 24;
const pageCache = new Map<string, Map<number, PdfReflowPage>>();

const PAGE_NUMBER_ONLY_RE = /^(?:page\s*)?(?:\d{1,4}|[ivxlcdm]{1,7})$/i;
const SENTENCE_END_RE = /[.!?"'”’):]\s*$/;
const SOFT_HYPHEN_END_RE = /[A-Za-z][-\u00AD]$/;

const median = (values: number[]): number => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

const normalizeText = (text: string): string => text.replace(/\s+/g, ' ').trim();

const joinLinesText = (prev: string, next: string): string => {
  if (!prev) return next;
  if (!next) return prev;
  if (SOFT_HYPHEN_END_RE.test(prev) && /^[a-z]/.test(next)) {
    return `${prev.slice(0, -1)}${next}`;
  }
  return `${prev} ${next}`;
};

const detectTwoColumnSplit = (spans: PdfReflowSpan[]): number | null => {
  const positioned = spans.filter(
    (s) =>
      s.text.trim().length > 0 &&
      typeof s.left === 'number' &&
      Number.isFinite(s.left) &&
      s.left >= 0,
  );
  if (positioned.length < 8) return null;

  const maxRight = Math.max(
    ...positioned.map((s) => (s.left ?? 0) + (typeof s.width === 'number' ? s.width : 0)),
  );
  const spanRange = maxRight || 100;
  const mid = spanRange * 0.5;
  const bandMargin = spanRange * 0.04;

  const leftCol = positioned.filter((s) => (s.left ?? 0) < mid - bandMargin);
  const rightCol = positioned.filter((s) => (s.left ?? 0) > mid + bandMargin);
  if (leftCol.length < 3 || rightCol.length < 3) return null;

  // Spans crossing the gutter indicate single-column layout.
  const crossing = positioned.filter((s) => {
    const l = s.left ?? 0;
    const r = l + (typeof s.width === 'number' && s.width > 0 ? s.width : 0);
    return l < mid - bandMargin && r > mid + bandMargin;
  });
  if (crossing.length > positioned.length * 0.2) return null;

  return mid;
};

const groupIntoLines = (spans: PdfReflowSpan[], column: 0 | 1): ReflowLine[] => {
  const sorted = [...spans].sort((a, b) => {
    const dt = (a.top ?? 0) - (b.top ?? 0);
    if (Math.abs(dt) > 0.8) return dt;
    return (a.left ?? 0) - (b.left ?? 0);
  });

  const fontSizes = sorted.map((s) => s.fontSize ?? 0).filter((f) => Number.isFinite(f) && f > 0);
  const baseFont = median(fontSizes) || 12;
  const lineTol = Math.max(1.2, baseFont * 0.35);

  const lines: ReflowLine[] = [];
  let sawSpaceBetween = false;
  let prevTrailingSpace = false;
  let prevSpanLeft: number | undefined;
  let prevSpanRight: number | undefined;
  let prevRawLen = 0;

  for (const span of sorted) {
    const raw = span.text ?? '';
    if (!raw.length) continue;
    const text = normalizeText(raw);
    if (!text) {
      sawSpaceBetween = true;
      continue;
    }
    const currLeadingSpace = /^\s/.test(raw);
    const currTrailingSpace = /\s$/.test(raw);
    const top = span.top ?? lines.length * (baseFont * 1.4);
    const left = span.left ?? 0;
    const hasWidth = typeof span.width === 'number' && span.width > 0;
    const width = hasWidth ? span.width! : 0;
    const fontSize = span.fontSize && span.fontSize > 0 ? span.fontSize : baseFont;

    const current = lines[lines.length - 1];
    if (current && Math.abs(current.top - top) <= lineTol) {
      let addSpace = sawSpaceBetween || prevTrailingSpace || currLeadingSpace;
      if (!addSpace) {
        if (prevSpanRight !== undefined && typeof span.left === 'number') {
          addSpace = left - prevSpanRight > Math.max(1.0, fontSize * 0.14);
        } else {
          // Detached PDF.js DOM has no computed width: join kerning-split letters when tightly spaced.
          const bothWordLetters = /[A-Za-z]$/.test(current.text) && /^[a-z]/.test(text);
          const stepOk =
            typeof span.left !== 'number' ||
            prevSpanLeft === undefined ||
            left - prevSpanLeft <= Math.max(2, prevRawLen * fontSize * 0.65);
          addSpace = !(bothWordLetters && stepOk);
        }
      }
      current.text = addSpace ? `${current.text} ${text}` : `${current.text}${text}`;
      current.left = Math.min(current.left, left);
      current.right = Math.max(current.right, left + width);
      current.fontSize = Math.max(current.fontSize, fontSize);
    } else {
      lines.push({ text, top, left, right: left + width, fontSize, column });
    }
    sawSpaceBetween = false;
    prevTrailingSpace = currTrailingSpace;
    prevSpanLeft = typeof span.left === 'number' ? span.left : undefined;
    prevSpanRight = hasWidth && typeof span.left === 'number' ? span.left + width : undefined;
    prevRawLen = raw.trim().length;
  }
  return lines;
};

export function reconstructReflowBlocks(spans: PdfReflowSpan[]): PdfReflowBlock[] {
  const nonEmpty = spans.filter((s) => s.text && s.text.trim().length > 0);
  if (!nonEmpty.length) return [];

  const withSpaces = spans.filter((s) => typeof s.text === 'string' && s.text.length > 0);

  const hasCoords = nonEmpty.some((s) => typeof s.top === 'number' && Number.isFinite(s.top));
  if (!hasCoords) {
    const raw = nonEmpty.map((s) => s.text).join('\n');
    return plainTextToReflowBlocks(raw);
  }

  const tops = nonEmpty.map((s) => s.top ?? 0);
  const minTop = Math.min(...tops);
  const maxTop = Math.max(...tops);
  const heightSpan = Math.max(1, maxTop - minTop);

  // Drop isolated running page-number-only spans near the top or bottom edge while preserving whitespace spans for kerning joins.
  const filtered = withSpaces.filter((s) => {
    const text = s.text.trim();
    if (!text) return true;
    if (!PAGE_NUMBER_ONLY_RE.test(text)) return true;
    const topPct = (((s.top ?? 0) - minTop) / heightSpan) * 100;
    return topPct > 8 && topPct < 92;
  });

  const colSplit = detectTwoColumnSplit(filtered.filter((s) => s.text.trim().length > 0));
  let orderedLines: ReflowLine[];
  if (colSplit !== null) {
    const leftSpans = filtered.filter((s) => (s.left ?? 0) <= colSplit);
    const rightSpans = filtered.filter((s) => (s.left ?? 0) > colSplit);
    orderedLines = [...groupIntoLines(leftSpans, 0), ...groupIntoLines(rightSpans, 1)];
  } else {
    orderedLines = groupIntoLines(filtered, 0);
  }

  if (!orderedLines.length) return [];

  const medianFont = median(orderedLines.map((l) => l.fontSize).filter((f) => f > 0)) || 12;
  const lineGaps: number[] = [];
  for (let i = 1; i < orderedLines.length; i += 1) {
    const prev = orderedLines[i - 1]!;
    const curr = orderedLines[i]!;
    if (prev.column !== curr.column) continue;
    const dy = curr.top - prev.top;
    if (dy > 0) lineGaps.push(dy);
  }
  const medianLineStep = median(lineGaps) || medianFont * 1.35;
  const paragraphGapThreshold = medianLineStep * 1.55;

  const blocks: PdfReflowBlock[] = [];
  let buffer = '';
  let prevLine: ReflowLine | null = null;

  const flushParagraph = () => {
    const cleaned = normalizeText(buffer);
    if (cleaned) blocks.push({ kind: 'paragraph', text: cleaned });
    buffer = '';
  };

  for (const line of orderedLines) {
    const isHeading = line.fontSize >= medianFont * 1.2 && line.text.length < 120;
    if (isHeading) {
      flushParagraph();
      blocks.push({ kind: 'heading', text: line.text });
      prevLine = line;
      continue;
    }

    if (prevLine) {
      const columnChanged = prevLine.column !== line.column;
      const dy = line.top - prevLine.top;
      const bigVerticalGap = !columnChanged && dy > paragraphGapThreshold;
      const indentedNewPara =
        !columnChanged &&
        line.left > prevLine.left + medianFont * 0.9 &&
        SENTENCE_END_RE.test(prevLine.text);
      const shortPrevEnded =
        !columnChanged &&
        SENTENCE_END_RE.test(prevLine.text) &&
        prevLine.text.length < 52 &&
        line.text.length > 0;

      if (columnChanged || bigVerticalGap || indentedNewPara || shortPrevEnded) {
        flushParagraph();
      }
    }

    buffer = joinLinesText(buffer, line.text);
    prevLine = line;
  }

  flushParagraph();
  return blocks;
}

export function plainTextToReflowBlocks(rawText: string): PdfReflowBlock[] {
  const normalized = rawText.replace(/\r\n?/g, '\n').trim();
  if (!normalized) return [];
  return normalized
    .split(/\n{2,}/)
    .map((chunk) => {
      const lines = chunk
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const joined = lines.reduce((acc, line) => joinLinesText(acc, line), '');
      return normalizeText(joined);
    })
    .filter(Boolean)
    .map((text) => ({
      kind:
        text.length < 80 && !SENTENCE_END_RE.test(text) && !/[;,]/.test(text)
          ? ('heading' as const)
          : ('paragraph' as const),
      text,
    }));
}

function readCachedPage(bookHash: string, pageIndex: number): PdfReflowPage | null {
  const bookMap = pageCache.get(bookHash);
  const hit = bookMap?.get(pageIndex);
  if (!hit || !bookMap) return null;
  bookMap.delete(pageIndex);
  bookMap.set(pageIndex, hit);
  return hit;
}

function writeCachedPage(bookHash: string, page: PdfReflowPage): void {
  let bookMap = pageCache.get(bookHash);
  if (!bookMap) {
    if (pageCache.size >= MAX_CACHE_BOOKS) {
      const oldestKey = pageCache.keys().next().value;
      if (oldestKey) pageCache.delete(oldestKey);
    }
    bookMap = new Map();
    pageCache.set(bookHash, bookMap);
  }
  bookMap.set(page.pageIndex, page);
  while (bookMap.size > MAX_CACHE_PAGES_PER_BOOK) {
    const oldestPage = bookMap.keys().next().value;
    if (oldestPage === undefined) break;
    bookMap.delete(oldestPage);
  }
}

export function invalidatePdfReflowCache(bookHash: string, pageIndex?: number): void {
  if (pageIndex === undefined) {
    pageCache.delete(bookHash);
    return;
  }
  pageCache.get(bookHash)?.delete(pageIndex);
}

const parseStyleNumber = (styleVal: string | undefined): number | undefined => {
  if (!styleVal) return undefined;
  const n = Number.parseFloat(styleVal);
  return Number.isFinite(n) ? n : undefined;
};

const extractSpansFromDoc = (doc: Document): { spans: PdfReflowSpan[]; rawText: string } => {
  const spanNodes = Array.from(doc.querySelectorAll('.textLayer span')) as HTMLElement[];
  if (spanNodes.length > 0) {
    const spans: PdfReflowSpan[] = spanNodes.map((el) => {
      const style = el.style;
      const top =
        parseStyleNumber(style.top) ??
        (el.getBoundingClientRect ? el.getBoundingClientRect().top || undefined : undefined);
      const left =
        parseStyleNumber(style.left) ??
        (el.getBoundingClientRect ? el.getBoundingClientRect().left || undefined : undefined);
      const width =
        parseStyleNumber(style.width) ??
        (el.getBoundingClientRect ? el.getBoundingClientRect().width || undefined : undefined);
      const fontSize = parseStyleNumber(style.fontSize);
      return {
        text: el.textContent ?? '',
        top,
        left,
        width,
        fontSize,
      };
    });
    const rawText = spans
      .map((s) => s.text)
      .join(' ')
      .trim();
    return { spans, rawText };
  }
  const bodyText = doc.body?.textContent?.trim() ?? '';
  return {
    spans: bodyText ? [{ text: bodyText }] : [],
    rawText: bodyText,
  };
};

export async function extractPdfPageForReflow(opts: {
  bookDoc: BookDoc | null | undefined;
  bookHash: string;
  pageIndex: number;
  fallbackOcrText?: string;
}): Promise<PdfReflowPage> {
  const { bookDoc, bookHash, pageIndex, fallbackOcrText } = opts;
  const cached = readCachedPage(bookHash, pageIndex);
  if (cached && cached.source !== 'empty') return cached;

  const section = bookDoc?.sections?.[pageIndex];
  let spans: PdfReflowSpan[] = [];
  let rawText = '';

  if (section?.createDocument) {
    try {
      const doc = await section.createDocument();
      const extracted = extractSpansFromDoc(doc);
      spans = extracted.spans;
      rawText = extracted.rawText;
    } catch {
      rawText = '';
    }
  }

  if (!isImageOnlyPage(rawText)) {
    const page: PdfReflowPage = {
      pageIndex,
      blocks: reconstructReflowBlocks(spans),
      source: 'textLayer',
      rawCharCount: rawText.length,
    };
    writeCachedPage(bookHash, page);
    return page;
  }

  const storedOcr = getEffectiveOcrText(getOcrPage(bookHash, pageIndex));
  const ocrText = (fallbackOcrText ?? storedOcr ?? '').trim();
  if (ocrText.length > 0) {
    const page: PdfReflowPage = {
      pageIndex,
      blocks: plainTextToReflowBlocks(ocrText),
      source: 'ocr',
      rawCharCount: ocrText.length,
    };
    writeCachedPage(bookHash, page);
    return page;
  }

  return {
    pageIndex,
    blocks: [],
    source: 'empty',
    rawCharCount: rawText.length,
  };
}
