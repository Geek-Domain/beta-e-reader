// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import PronunciationRulesPanel from '@/components/tts/PronunciationRulesPanel';

const storeState = vi.hoisted(() => ({
  rules: [] as Array<{
    id: string;
    scope: 'book' | 'library';
    pattern: string;
    replacement: string;
    enabled: boolean;
    isRegex: boolean;
    order: number;
    wholeWord?: boolean;
    caseSensitive?: boolean;
    onlyForTTS?: boolean;
    lang?: string;
  }>,
  addRule: vi.fn(),
  toggleRule: vi.fn(),
  removeRule: vi.fn(),
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({ envConfig: {} }),
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (s: string) => s,
}));

vi.mock('@/store/proofreadStore', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/store/proofreadStore')>();
  return {
    ...actual,
    useProofreadStore: () => ({
      getGlobalRules: () => storeState.rules.filter((r) => r.scope === 'library'),
      getBookRules: () => storeState.rules.filter((r) => r.scope === 'book'),
      addRule: async (_env: unknown, _bookKey: string, opts: (typeof storeState.rules)[number]) => {
        storeState.addRule(opts);
        const created = {
          ...opts,
          id: `rule-${storeState.rules.length + 1}`,
          enabled: true,
          isRegex: false,
          order: storeState.rules.length + 1,
        };
        storeState.rules.push(created);
        return created;
      },
      toggleRule: async (_env: unknown, _bookKey: string, id: string) => {
        storeState.toggleRule(id);
        const target = storeState.rules.find((r) => r.id === id);
        if (target) target.enabled = !target.enabled;
      },
      removeRule: async (_env: unknown, _bookKey: string, id: string) => {
        storeState.removeRule(id);
        storeState.rules = storeState.rules.filter((r) => r.id !== id);
      },
    }),
  };
});

describe('PronunciationRulesPanel', () => {
  beforeEach(() => {
    storeState.rules = [];
    storeState.addRule.mockClear();
    storeState.toggleRule.mockClear();
    storeState.removeRule.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  it('adds whole-word pronunciation overrides, updates live preview, flags conflicts, and resets rules', async () => {
    render(<PronunciationRulesPanel bookKey='book-1' defaultLang='en' onBack={vi.fn()} />);

    const output = screen.getByTestId('pronunciation-preview-output');
    expect(output.textContent).toBe(
      'U S Aid met in Saint Petersburg from 2000 to 2007 near 123 Main St.',
    );

    fireEvent.change(screen.getByPlaceholderText('e.g. USAID or Dr.'), {
      target: { value: 'Ngozi' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g. U S Aid or Doctor'), {
      target: { value: 'En-go-zee' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add pronunciation rule' }));

    await screen.findByText('Pronunciation rule added.');
    expect(storeState.addRule).toHaveBeenCalledWith(
      expect.objectContaining({
        pattern: 'Ngozi',
        replacement: 'En-go-zee',
        onlyForTTS: true,
        wholeWord: true,
      }),
    );

    fireEvent.change(screen.getByLabelText('Preview sample sentence'), {
      target: { value: 'Ngozi spoke at USAID.' },
    });
    expect(screen.getByTestId('pronunciation-preview-output').textContent).toBe(
      'En-go-zee spoke at U S Aid.',
    );

    // Add a conflicting global rule for the same pattern
    fireEvent.change(screen.getByLabelText('Scope'), { target: { value: 'library' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. USAID or Dr.'), {
      target: { value: 'Ngozi' },
    });
    fireEvent.change(screen.getByPlaceholderText('e.g. U S Aid or Doctor'), {
      target: { value: 'Go-zee' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Add pronunciation rule' }));

    await screen.findByText(/Conflicting pronunciation rules detected/);

    fireEvent.click(screen.getByRole('button', { name: 'Reset TTS rules' }));
    await screen.findByText('All TTS pronunciation rules reset.');
    expect(storeState.rules).toHaveLength(0);
  });
});
