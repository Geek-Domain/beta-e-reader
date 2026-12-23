// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StudyToolsContent } from '@/components/study/StudyToolsPanel';
import { getExternalAiStudyConsent, setExternalAiStudyConsent } from '@/services/study/localStudy';

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string, p?: Record<string, unknown>) =>
    p ? s.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(p[k] ?? '')) : s,
}));

vi.mock('@/components/Dialog', () => ({
  default: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}));

describe('StudyToolsContent', () => {
  afterEach(() => {
    setExternalAiStudyConsent(false);
    cleanup();
  });

  it('defaults external AI consent to off even with Edge TTS, enforces spoiler boundary, and clears consent on delete', () => {
    render(
      <StudyToolsContent
        bookHash='book-study-1'
        currentSectionIndex={0}
        selectedVoiceEngine='edge-tts'
        sections={[
          {
            sectionIndex: 0,
            text: 'Monetary stability requires transparent reserve management.',
          },
          {
            sectionIndex: 1,
            text: 'SPOILER SECTION: Unexpected resignation happened in December.',
          },
        ]}
        vocabEntries={[{ term: 'Monetary', definition: 'Relating to currency and reserves.' }]}
      />,
    );

    expect(
      screen.getByText('Local extractive mode active — zero book content leaves this device.'),
    ).toBeTruthy();
    expect(screen.queryByText(/Unexpected resignation/)).toBeNull();
    expect(screen.getByText('Monetary:')).toBeTruthy();

    const toggle = screen.getByRole('checkbox');
    fireEvent.click(toggle);
    expect(getExternalAiStudyConsent()).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Delete study cache & revoke consent' }));
    expect(getExternalAiStudyConsent()).toBe(false);
    expect(screen.getByText('Local study data and external AI consent cleared.')).toBeTruthy();
  });
});
