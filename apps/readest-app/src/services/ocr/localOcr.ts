import type { OsPlatform } from '@/types/system';
import { tryNativeOcrPdfPage } from '@/utils/tauriPdfBridge';

export interface LocalOcrPageResult {
  bookHash: string;
  pageIndex: number;
  text: string;
  correctedText?: string;
  confidence: number;
  uncertain: boolean;
  rotationDeg: number;
  columnsDetected: number;
  langHint: string;
  updatedAt: number;
}

export interface LocalOcrEngineOutput {
  text: string;
  confidence: number;
  rotationDeg?: number;
  columnsDetected?: number;
  langHint?: string;
}

export type LocalOcrEngine = (input: {
  bookHash: string;
  pageIndex: number;
  pageImageAltText?: string;
  signal: AbortSignal;
  onProgress: (percent: number) => void;
}) => Promise<LocalOcrEngineOutput>;

export const UNCERTAIN_OCR_CONFIDENCE = 0.72;
const OCR_STORAGE_PREFIX = 'beta-e-reader:local-ocr:v1:';

export function isImageOnlyPage(extractedText: string, hasImageLayer = true): boolean {
  const clean = extractedText.replace(/\s+/g, ' ').trim();
  return clean.length < 24 && hasImageLayer;
}

function storageKey(bookHash: string): string {
  return `${OCR_STORAGE_PREFIX}${bookHash}`;
}

export function loadBookOcrMap(bookHash: string): Record<number, LocalOcrPageResult> {
  if (!bookHash || typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(storageKey(bookHash));
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, LocalOcrPageResult>;
    const map: Record<number, LocalOcrPageResult> = {};
    for (const [key, val] of Object.entries(parsed)) {
      const idx = Number(key);
      if (Number.isInteger(idx) && val && typeof val.text === 'string') {
        map[idx] = val;
      }
    }
    return map;
  } catch {
    return {};
  }
}

function saveBookOcrMap(bookHash: string, map: Record<number, LocalOcrPageResult>): void {
  if (!bookHash || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(storageKey(bookHash), JSON.stringify(map));
  } catch {
    // Best-effort persistence when storage quota is tight.
  }
}

export function getEffectiveOcrText(entry: LocalOcrPageResult | undefined): string {
  if (!entry) return '';
  return (entry.correctedText ?? entry.text).trim();
}

export function getOcrPage(bookHash: string, pageIndex: number): LocalOcrPageResult | undefined {
  return loadBookOcrMap(bookHash)[pageIndex];
}

export function getOcrTextForSpeech(bookHash: string, pageIndex: number): string {
  return getEffectiveOcrText(getOcrPage(bookHash, pageIndex));
}

export function searchBookOcr(
  bookHash: string,
  query: string,
): Array<{ pageIndex: number; snippet: string }> {
  const trimmed = query.trim().toLowerCase();
  if (!trimmed) return [];
  const entries = Object.values(loadBookOcrMap(bookHash)).sort((a, b) => a.pageIndex - b.pageIndex);
  const matches: Array<{ pageIndex: number; snippet: string }> = [];
  for (const entry of entries) {
    const text = getEffectiveOcrText(entry);
    const idx = text.toLowerCase().indexOf(trimmed);
    if (idx !== -1) {
      const start = Math.max(0, idx - 32);
      const end = Math.min(text.length, idx + trimmed.length + 48);
      matches.push({ pageIndex: entry.pageIndex, snippet: text.slice(start, end) });
    }
  }
  return matches;
}

export function saveOcrCorrection(
  bookHash: string,
  pageIndex: number,
  correctedText: string,
): LocalOcrPageResult | null {
  const map = loadBookOcrMap(bookHash);
  const existing = map[pageIndex];
  if (!existing) return null;
  const updated: LocalOcrPageResult = {
    ...existing,
    correctedText,
    updatedAt: Date.now(),
  };
  map[pageIndex] = updated;
  saveBookOcrMap(bookHash, map);
  return updated;
}

export function resetOcrPageToOriginal(
  bookHash: string,
  pageIndex: number,
): LocalOcrPageResult | null {
  const map = loadBookOcrMap(bookHash);
  const existing = map[pageIndex];
  if (!existing) return null;
  const updated: LocalOcrPageResult = {
    ...existing,
    correctedText: undefined,
    updatedAt: Date.now(),
  };
  map[pageIndex] = updated;
  saveBookOcrMap(bookHash, map);
  return updated;
}

export function clearBookOcrCache(bookHash: string): void {
  if (!bookHash || typeof localStorage === 'undefined') return;
  try {
    localStorage.removeItem(storageKey(bookHash));
  } catch {}
}

/**
 * Default offline fallback when no native platform OCR module is attached:
 * never issues external HTTP requests and recovers embedded image alt/metadata
 * while flagging low confidence cleanly when offline OCR plugin is absent.
 */
export const localFallbackOcrEngine: LocalOcrEngine = async ({
  pageIndex,
  pageImageAltText,
  signal,
  onProgress,
}) => {
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  onProgress(35);
  await Promise.resolve();
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  onProgress(100);
  const text = (pageImageAltText || '').trim();
  return {
    text: text || `[Scanned page ${pageIndex + 1}: enter or verify transcription offline]`,
    confidence: text ? 0.78 : 0.45,
    rotationDeg: 0,
    columnsDetected: 1,
    langHint: 'en',
  };
};

/**
 * Create a local-only OCR engine that delegates to Android's native
 * PdfRenderer + Tesseract4Android command when a local/content PDF path is
 * available, falling back cleanly when running on web/desktop or without a path.
 */
export function createNativePdfOcrEngine(opts: {
  resolveFilePath: () => Promise<string | null>;
  osPlatform?: OsPlatform;
  langHint?: string;
  maxLongEdge?: number;
  fallback?: LocalOcrEngine;
}): LocalOcrEngine {
  const {
    resolveFilePath,
    osPlatform,
    langHint,
    maxLongEdge = 2200,
    fallback = localFallbackOcrEngine,
  } = opts;
  return async (input) => {
    if (input.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    input.onProgress(15);
    const filePath = (await resolveFilePath())?.trim() || undefined;
    if (input.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    input.onProgress(40);
    const native = await tryNativeOcrPdfPage({
      filePath,
      pageIndex: input.pageIndex,
      maxLongEdge,
      lang: langHint,
      osPlatform,
    });
    if (input.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    if (!native) {
      return fallback(input);
    }
    input.onProgress(95);
    return {
      text: native.text,
      confidence: native.confidence,
      rotationDeg: native.rotationDeg,
      columnsDetected: native.columnsDetected,
      langHint: native.langHint,
    };
  };
}

export async function runLocalOcr(opts: {
  bookHash: string;
  pageIndex: number;
  pageImageAltText?: string;
  signal: AbortSignal;
  onProgress?: (percent: number) => void;
  engine?: LocalOcrEngine;
}): Promise<LocalOcrPageResult> {
  const {
    bookHash,
    pageIndex,
    pageImageAltText,
    signal,
    onProgress = () => {},
    engine = localFallbackOcrEngine,
  } = opts;
  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  onProgress(5);

  const output = await engine({
    bookHash,
    pageIndex,
    pageImageAltText,
    signal,
    onProgress: (p) => onProgress(Math.min(99, Math.max(0, Math.round(p)))),
  });

  if (signal.aborted) throw new DOMException('Cancelled', 'AbortError');
  onProgress(100);

  const confidence = Math.max(0, Math.min(1, output.confidence));
  const entry: LocalOcrPageResult = {
    bookHash,
    pageIndex,
    text: output.text,
    confidence,
    uncertain: confidence < UNCERTAIN_OCR_CONFIDENCE,
    rotationDeg: output.rotationDeg ?? 0,
    columnsDetected: output.columnsDetected ?? 1,
    langHint: output.langHint ?? 'en',
    updatedAt: Date.now(),
  };

  const map = loadBookOcrMap(bookHash);
  map[pageIndex] = entry;
  saveBookOcrMap(bookHash, map);
  return entry;
}
