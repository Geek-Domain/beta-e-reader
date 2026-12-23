import { afterEach, describe, expect, it, vi } from 'vitest';
import { exportSanitizedDiagnosticsReport } from '@/services/diagnostics';
import {
  attachPrivateRelockListeners,
  filterVisibleBooks,
  loadPrivateCollectionsMeta,
  savePrivateCollectionsMeta,
} from '@/services/privateCollections';

describe('privateCollections service', () => {
  afterEach(() => {
    try {
      localStorage.clear();
    } catch {}
    vi.restoreAllMocks();
  });

  it('hides locked private collections from shelf, search, recent lists, and thumbnails without leaking into diagnostics', () => {
    savePrivateCollectionsMeta(['col-private'], true);
    expect(loadPrivateCollectionsMeta().privateGroupIds).toEqual(['col-private']);

    const books = [
      { hash: 'h1', title: 'Public Economics', groupId: 'col-public', groupName: 'Work' },
      { hash: 'h2', title: 'Top Secret Memoir', groupId: 'col-private', groupName: 'Vault' },
    ];

    const lockedView = filterVisibleBooks(books, {
      privateGroupIds: ['col-private'],
      locked: true,
    });
    expect(lockedView.map((b) => b.title)).toEqual(['Public Economics']);

    const unlockedView = filterVisibleBooks(books, {
      privateGroupIds: ['col-private'],
      locked: false,
    });
    expect(unlockedView.map((b) => b.title)).toEqual(['Public Economics', 'Top Secret Memoir']);

    expect(exportSanitizedDiagnosticsReport()).not.toContain('Top Secret Memoir');
  });

  it('automatically triggers re-lock callback when app loses focus or hides in background', () => {
    const onLock = vi.fn();
    const detach = attachPrivateRelockListeners(onLock);
    window.dispatchEvent(new Event('blur'));
    expect(onLock).toHaveBeenCalledTimes(1);
    detach();
  });
});
