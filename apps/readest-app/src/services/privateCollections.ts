import type { Book } from '@/types/book';

export interface PrivateCollectionsState {
  privateGroupIds: string[];
  locked: boolean;
  reLockOnBackground: boolean;
}

const PRIVATE_META_KEY = 'beta-e-reader:private-collections:v1';

export function loadPrivateCollectionsMeta(): {
  privateGroupIds: string[];
  reLockOnBackground: boolean;
} {
  if (typeof localStorage === 'undefined') {
    return { privateGroupIds: [], reLockOnBackground: true };
  }
  try {
    const raw = localStorage.getItem(PRIVATE_META_KEY);
    if (!raw) return { privateGroupIds: [], reLockOnBackground: true };
    const parsed = JSON.parse(raw) as Partial<PrivateCollectionsState>;
    const ids = Array.isArray(parsed.privateGroupIds)
      ? parsed.privateGroupIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : [];
    return {
      privateGroupIds: [...new Set(ids)],
      reLockOnBackground: parsed.reLockOnBackground !== false,
    };
  } catch {
    return { privateGroupIds: [], reLockOnBackground: true };
  }
}

export function savePrivateCollectionsMeta(
  privateGroupIds: string[],
  reLockOnBackground = true,
): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(
      PRIVATE_META_KEY,
      JSON.stringify({
        privateGroupIds: [...new Set(privateGroupIds)],
        reLockOnBackground,
      }),
    );
  } catch {}
}

export function isBookInPrivateCollection(
  book: Pick<Book, 'groupId' | 'groupName'>,
  privateIds: Set<string>,
): boolean {
  if (book.groupId && privateIds.has(book.groupId)) return true;
  if (book.groupName && privateIds.has(book.groupName)) return true;
  return false;
}

/**
 * Filter library books for shelf, search, recent list, and cover thumbnail
 * strips: books inside locked private collections are completely excluded until
 * unlocked.
 */
export function filterVisibleBooks<T extends Pick<Book, 'groupId' | 'groupName' | 'title'>>(
  books: T[],
  state: Pick<PrivateCollectionsState, 'privateGroupIds' | 'locked'>,
): T[] {
  if (!state.locked || state.privateGroupIds.length === 0) {
    return books;
  }
  const hidden = new Set(state.privateGroupIds);
  return books.filter((book) => !isBookInPrivateCollection(book, hidden));
}

export function attachPrivateRelockListeners(onLock: () => void): () => void {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return () => {};
  }
  const onVisibility = () => {
    if (document.hidden) onLock();
  };
  const onBlur = () => {
    onLock();
  };
  document.addEventListener('visibilitychange', onVisibility);
  window.addEventListener('blur', onBlur);
  return () => {
    document.removeEventListener('visibilitychange', onVisibility);
    window.removeEventListener('blur', onBlur);
  };
}
