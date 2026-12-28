import { describe, expect, it, vi, beforeEach } from 'vitest';
import {
  extractPdfPageForReflow,
  invalidatePdfReflowCache,
  reconstructReflowBlocks,
} from '@/services/pdf/pdfReflow';
import type { BookDoc } from '@/libs/document';

const mockOcrStore = new Map<string, string>();

vi.mock('@/services/ocr/localOcr', () => ({
  isImageOnlyPage: (text: string) => text.trim().length < 24,
  getOcrPage: (bookHash: string, pageIndex: number) => {
    const t = mockOcrStore.get(`${bookHash}:${pageIndex}`);
    return t ? { text: t, correctedText: undefined } : null;
  },
  getEffectiveOcrText: (page: { text?: string; correctedText?: string } | null) =>
    page ? (page.correctedText ?? page.text ?? '') : '',
}));

describe('pdfReflow', () => {
  beforeEach(() => {
    mockOcrStore.clear();
    invalidatePdfReflowCache('hash-1');
  });

  it('joins wrapped single-column lines and de-hyphenates soft line breaks', () => {
    const blocks = reconstructReflowBlocks([
      { text: '14', top: 10, left: 200, width: 20, fontSize: 10 },
      { text: 'Introduction', top: 80, left: 50, width: 120, fontSize: 18 },
      { text: 'This is a long para-', top: 120, left: 50, width: 240, fontSize: 12 },
      { text: 'graph across lines.', top: 138, left: 50, width: 180, fontSize: 12 },
      { text: 'Second paragraph starts here.', top: 180, left: 50, width: 220, fontSize: 12 },
      { text: 'xiv', top: 600, left: 200, width: 20, fontSize: 10 },
    ]);

    expect(blocks).toEqual([
      { kind: 'heading', text: 'Introduction' },
      { kind: 'paragraph', text: 'This is a long paragraph across lines.' },
      { kind: 'paragraph', text: 'Second paragraph starts here.' },
    ]);
  });

  it('orders two-column academic pages left column first then right column', () => {
    const blocks = reconstructReflowBlocks([
      { text: 'Left line one', top: 100, left: 40, width: 120, fontSize: 12 },
      { text: 'Right line one', top: 100, left: 260, width: 120, fontSize: 12 },
      { text: 'Left line two', top: 118, left: 40, width: 120, fontSize: 12 },
      { text: 'Right line two', top: 118, left: 260, width: 120, fontSize: 12 },
      { text: 'Left line three.', top: 136, left: 40, width: 120, fontSize: 12 },
      { text: 'Right line three.', top: 136, left: 260, width: 120, fontSize: 12 },
      { text: 'Left line four', top: 175, left: 40, width: 120, fontSize: 12 },
      { text: 'Right line four', top: 175, left: 260, width: 120, fontSize: 12 },
    ]);

    expect(blocks.map((b) => b.text)).toEqual([
      'Left line one Left line two Left line three.',
      'Left line four',
      'Right line one Right line two Right line three.',
      'Right line four',
    ]);
  });

  it('falls back to stored OCR text when PDF page is image-only', async () => {
    mockOcrStore.set(
      'hash-1:2',
      'Scanned OCR paragraph recovered cleanly from the offline Tesseract engine.\n\nSecond OCR paragraph.',
    );
    const fakeBookDoc = {
      sections: [
        null,
        null,
        {
          id: 2,
          createDocument: async () => {
            const doc = document.implementation.createHTMLDocument('page');
            doc.body.textContent = '  ';
            return doc;
          },
        },
      ],
    } as unknown as BookDoc;

    const page = await extractPdfPageForReflow({
      bookDoc: fakeBookDoc,
      bookHash: 'hash-1',
      pageIndex: 2,
    });

    expect(page.source).toBe('ocr');
    expect(page.blocks).toHaveLength(2);
    expect(page.blocks[0]?.text).toContain('Scanned OCR paragraph');
  });

  it('joins kerning-split spans on the same line without inserting bogus spaces', () => {
    const blocks = reconstructReflowBlocks([
      { text: 'the', top: 100, left: 40, fontSize: 12 },
      { text: ' ', top: 100, left: 60, fontSize: 12 },
      { text: 'Commit', top: 100, left: 64, fontSize: 12 },
      { text: 'tee', top: 100, left: 96, fontSize: 12 },
      { text: ' was', top: 100, left: 112, fontSize: 12 },
    ]);
    expect(blocks).toHaveLength(1);
    expect(blocks[0]?.text).toBe('the Committee was');
  });
});
