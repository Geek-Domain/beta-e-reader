// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewSettings } from '@/types/book';
import PageTurnAnimationPanel from '@/components/settings/PageTurnAnimationPanel';

const mocks = vi.hoisted(() => ({
  saveViewSettings: vi.fn().mockResolvedValue(undefined),
  applyPageTurnAttributes: vi.fn(),
  renderer: {
    setAttribute: vi.fn(),
    removeAttribute: vi.fn(),
  },
  viewSettings: {
    animated: true,
    pageTurnStyle: 'slide',
    reverseSwipeDirection: false,
    isEink: false,
  } as Partial<ViewSettings>,
}));

vi.mock('@/hooks/useTranslation', () => ({
  useTranslation: () => (key: string) => key,
}));

vi.mock('@/context/EnvContext', () => ({
  useEnv: () => ({
    envConfig: {},
    appService: { isAndroidApp: true },
  }),
}));

vi.mock('@/helpers/settings', () => ({
  saveViewSettings: mocks.saveViewSettings,
}));

vi.mock('@/app/reader/hooks/useCapturedTurn', () => ({
  applyPageTurnAttributes: mocks.applyPageTurnAttributes,
}));

vi.mock('@/services/buildingHub', () => ({
  isBuildingHub: () => true,
}));

vi.mock('@/store/bookDataStore', () => ({
  useBookDataStore: () => ({
    getBookData: () => ({ isFixedLayout: false }),
  }),
}));

vi.mock('@/store/readerStore', () => ({
  useReaderStore: () => ({
    getView: () => ({ renderer: mocks.renderer }),
    getViewSettings: () => mocks.viewSettings,
  }),
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: () => ({
    settings: { globalViewSettings: mocks.viewSettings },
  }),
}));

describe('PageTurnAnimationPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.viewSettings = {
      animated: true,
      pageTurnStyle: 'slide',
      reverseSwipeDirection: false,
      isEink: false,
    };
  });

  afterEach(() => {
    cleanup();
  });

  it('persists Paper Curl, Push, and None selections and toggles Swipe Direction', async () => {
    const onSync = vi.fn();
    render(<PageTurnAnimationPanel bookKey='book-1' onBack={vi.fn()} onSync={onSync} />);

    fireEvent.click(screen.getByRole('button', { name: /Paper Curl/i }));
    await waitFor(() =>
      expect(mocks.saveViewSettings).toHaveBeenCalledWith(
        {},
        'book-1',
        'pageTurnStyle',
        'curl',
        false,
        false,
      ),
    );
    expect(onSync).toHaveBeenCalledWith(
      expect.objectContaining({ animated: true, pageTurnStyle: 'curl' }),
    );

    fireEvent.click(screen.getByRole('button', { name: /Push/i }));
    await waitFor(() =>
      expect(mocks.saveViewSettings).toHaveBeenCalledWith(
        {},
        'book-1',
        'pageTurnStyle',
        'push',
        false,
        false,
      ),
    );

    fireEvent.click(screen.getByRole('button', { name: /None \(Instant\)/i }));
    await waitFor(() =>
      expect(mocks.saveViewSettings).toHaveBeenCalledWith(
        {},
        'book-1',
        'animated',
        false,
        false,
        false,
      ),
    );
    expect(mocks.renderer.removeAttribute).toHaveBeenCalledWith('animated');

    const reverseToggle = screen.getByRole('checkbox', {
      name: /Reverse Swipe Direction/i,
    }) as HTMLInputElement;
    expect(reverseToggle.checked).toBe(false);
    fireEvent.click(reverseToggle);
    await waitFor(() =>
      expect(mocks.saveViewSettings).toHaveBeenCalledWith(
        {},
        'book-1',
        'reverseSwipeDirection',
        true,
        false,
        false,
      ),
    );
    expect(mocks.applyPageTurnAttributes).toHaveBeenCalled();
  });

  it('shows active book direction and resets RTL books to LTR', async () => {
    mocks.viewSettings = {
      animated: true,
      pageTurnStyle: 'slide',
      reverseSwipeDirection: false,
      rtl: true,
      isEink: false,
    };
    const onSync = vi.fn();
    render(<PageTurnAnimationPanel bookKey='book-rtl' onBack={vi.fn()} onSync={onSync} />);

    expect(
      screen.getByText(/Active book direction: RTL · Left-to-right = Next page/i),
    ).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /Reset Book Direction to LTR/i }));
    await waitFor(() =>
      expect(mocks.saveViewSettings).toHaveBeenCalledWith(
        {},
        'book-rtl',
        'writingMode',
        'horizontal-tb',
        true,
        false,
      ),
    );
    expect(mocks.viewSettings.rtl).toBe(false);
    expect(onSync).toHaveBeenCalledWith({
      animated: true,
      pageTurnStyle: 'slide',
      reverseSwipeDirection: false,
    });
  });

  it('hides Reset Book Direction button for LTR books', () => {
    render(<PageTurnAnimationPanel bookKey='book-ltr' onBack={vi.fn()} />);

    expect(
      screen.getByText(/Active book direction: LTR · Right-to-left = Next page/i),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Reset Book Direction to LTR/i })).toBeNull();
  });
});
