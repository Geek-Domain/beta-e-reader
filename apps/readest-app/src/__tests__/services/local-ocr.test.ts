import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clearBookOcrCache,
  createNativePdfOcrEngine,
  getOcrPage,
  getOcrTextForSpeech,
  isImageOnlyPage,
  resetOcrPageToOriginal,
  runLocalOcr,
  saveOcrCorrection,
  searchBookOcr,
} from '@/services/ocr/localOcr';
import * as tauriPdfBridge from '@/utils/tauriPdfBridge';

describe('localOcr service', () => {
  afterEach(() => {
    clearBookOcrCache('book-ocr-1');
    vi.restoreAllMocks();
  });

  it('detects image-only pages, flags low confidence, and never invokes network fetch', async () => {
    expect(isImageOnlyPage('', true)).toBe(true);
    expect(isImageOnlyPage('Sufficient text content from selectable layer', true)).toBe(false);

    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);

    const controller = new AbortController();
    const progressEvents: number[] = [];
    const res = await runLocalOcr({
      bookHash: 'book-ocr-1',
      pageIndex: 2,
      signal: controller.signal,
      onProgress: (p) => progressEvents.push(p),
      engine: async ({ onProgress }) => {
        onProgress(50);
        return {
          text: 'faded scan fragment x^2',
          confidence: 0.58,
          rotationDeg: 90,
          columnsDetected: 2,
          langHint: 'en',
        };
      },
    });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(res.uncertain).toBe(true);
    expect(res.rotationDeg).toBe(90);
    expect(res.columnsDetected).toBe(2);
    expect(progressEvents).toContain(100);
    vi.unstubAllGlobals();
  });

  it('supports cancellation, persisted corrections across reload, search/TTS retrieval, recovery, and cache deletion', async () => {
    const cancelledController = new AbortController();
    cancelledController.abort();
    await expect(
      runLocalOcr({
        bookHash: 'book-ocr-1',
        pageIndex: 0,
        signal: cancelledController.signal,
      }),
    ).rejects.toThrow();

    await runLocalOcr({
      bookHash: 'book-ocr-1',
      pageIndex: 4,
      signal: new AbortController().signal,
      engine: async () => ({
        text: 'Table 1: Fiscal deficit declined.',
        confidence: 0.91,
      }),
    });

    saveOcrCorrection('book-ocr-1', 4, 'Table 1: Fiscal deficit declined to 1.5%.');
    expect(getOcrTextForSpeech('book-ocr-1', 4)).toBe('Table 1: Fiscal deficit declined to 1.5%.');
    expect(searchBookOcr('book-ocr-1', '1.5%')).toHaveLength(1);

    resetOcrPageToOriginal('book-ocr-1', 4);
    expect(getOcrTextForSpeech('book-ocr-1', 4)).toBe('Table 1: Fiscal deficit declined.');

    clearBookOcrCache('book-ocr-1');
    expect(getOcrPage('book-ocr-1', 4)).toBeUndefined();
  });

  it('delegates to native Android PDF OCR when available and falls back cleanly otherwise', async () => {
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    const nativeSpy = vi.spyOn(tauriPdfBridge, 'tryNativeOcrPdfPage').mockResolvedValueOnce({
      text: 'Recognised offline text',
      confidence: 0.92,
      rotationDeg: 0,
      columnsDetected: 1,
      langHint: 'eng',
    });

    const progress: number[] = [];
    const engine = createNativePdfOcrEngine({
      resolveFilePath: async () => '/storage/emulated/0/Books/scan.pdf',
      osPlatform: 'android',
      langHint: 'en-US',
    });
    const out = await runLocalOcr({
      bookHash: 'book-ocr-1',
      pageIndex: 3,
      signal: new AbortController().signal,
      onProgress: (p) => progress.push(p),
      engine,
    });
    expect(nativeSpy).toHaveBeenCalledWith({
      filePath: '/storage/emulated/0/Books/scan.pdf',
      pageIndex: 3,
      maxLongEdge: 2200,
      lang: 'en-US',
      osPlatform: 'android',
    });
    expect(out.text).toBe('Recognised offline text');
    expect(out.uncertain).toBe(false);
    expect(progress).toContain(100);
    expect(fetchSpy).not.toHaveBeenCalled();

    nativeSpy.mockResolvedValueOnce(null);
    const fallbackOut = await runLocalOcr({
      bookHash: 'book-ocr-1',
      pageIndex: 1,
      pageImageAltText: 'Fallback alt',
      signal: new AbortController().signal,
      engine,
    });
    expect(fallbackOut.text).toBe('Fallback alt');
    vi.unstubAllGlobals();
  });
});
