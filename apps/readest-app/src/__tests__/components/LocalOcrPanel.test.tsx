// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LocalOcrContent } from '@/components/ocr/LocalOcrPanel';
import { clearBookOcrCache } from '@/services/ocr/localOcr';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, p?: Record<string, unknown>) =>
    p ? s.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(p[k] ?? '')) : s,
}));

vi.mock('@/components/Dialog', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

describe('LocalOcrContent', () => {
  afterEach(() => {
    clearBookOcrCache('pdf-hash-1');
    cleanup();
  });

  it('runs local OCR, flags low confidence, saves correction, speaks, searches, and deletes cache', async () => {
    const onSpeak = vi.fn();
    render(
      <LocalOcrContent
        bookHash='pdf-hash-1'
        pageIndex={1}
        onUseForSpeech={onSpeak}
        engine={async ({ onProgress }) => {
          onProgress(70);
          return { text: 'Raw scanned text', confidence: 0.61, rotationDeg: 0, columnsDetected: 2 };
        }}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Run local OCR on page' }));
    await screen.findByText('Low confidence scan — please review text');

    const editor = screen.getByLabelText('Recognised page text') as HTMLTextAreaElement;
    expect(editor.value).toBe('Raw scanned text');
    fireEvent.change(editor, { target: { value: 'Corrected scanned text' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
    await screen.findByText('OCR correction saved on this device.');

    fireEvent.click(screen.getByRole('button', { name: 'Read recognised text aloud' }));
    expect(onSpeak).toHaveBeenCalledWith('Corrected scanned text');

    fireEvent.change(screen.getByLabelText('Search OCR recognised pages'), {
      target: { value: 'Corrected' },
    });
    expect(screen.getAllByText(/Corrected scanned text/).length).toBeGreaterThanOrEqual(2);

    fireEvent.click(screen.getByRole('button', { name: 'Delete OCR cache' }));
    await screen.findByText('Deleted local OCR cache for this book.');
  });
});
