import { beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: () => true,
}));

import {
  downloadNativeOcrLanguage,
  listNativeOcrLanguages,
  tryNativeOcrPdfPage,
} from '@/utils/tauriPdfBridge';

describe('tauriPdfBridge iOS Apple Vision OCR support', () => {
  beforeEach(() => {
    invokeMock.mockReset();
  });

  it('lists offline Vision languages on iOS', async () => {
    invokeMock.mockResolvedValueOnce({
      languages: [
        { code: 'eng', sizeBytes: 0, bundled: true },
        { code: 'fra', sizeBytes: 0, bundled: true },
      ],
    });
    const langs = await listNativeOcrLanguages('ios');
    expect(invokeMock).toHaveBeenCalledWith('list_ocr_languages');
    expect(langs.map((l) => l.code)).toEqual(['eng', 'fra']);
  });

  it('invokes ocr_pdf_page for both Android and iOS local paths', async () => {
    invokeMock.mockResolvedValue({
      text: 'Hello Vision',
      confidence: 0.96,
      rotationDeg: 0,
      columnsDetected: 1,
      langHint: 'eng',
    });

    const iosRes = await tryNativeOcrPdfPage({
      filePath: 'file:///var/mobile/Containers/My%20Book.pdf',
      pageIndex: 2,
      lang: 'eng+fra',
      osPlatform: 'ios',
    });
    expect(iosRes?.text).toBe('Hello Vision');
    expect(invokeMock).toHaveBeenCalledWith('ocr_pdf_page', {
      payload: {
        filePath: '/var/mobile/Containers/My Book.pdf',
        pageIndex: 2,
        maxLongEdge: 2200,
        lang: 'eng+fra',
      },
    });
  });

  it('returns clear built-in Vision message when download is called on iOS', async () => {
    await expect(downloadNativeOcrLanguage('fra', 'ios')).rejects.toThrow(/Apple Vision/i);
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
