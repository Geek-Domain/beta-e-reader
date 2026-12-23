import { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import {
  PiHeartbeat,
  PiCaretDown,
  PiShuffle,
  PiArrowRight,
  PiBookOpenText,
  PiArrowUUpLeft,
} from 'react-icons/pi';
import type { Book } from '@/types/book';
import BookCover from '@/components/BookCover';
import { formatAuthors } from '@/utils/book';
import { useTranslation } from '@/hooks/useTranslation';
import {
  attachPrivateRelockListeners,
  filterVisibleBooks,
  loadPrivateCollectionsMeta,
} from '@/services/privateCollections';
import './BetaDesk.css';

const Health = dynamic(() => import('@/components/BetaHealth'), { ssr: false });

export function shelfSummary(books: Book[]) {
  let current: Book | undefined;
  let finished = 0;
  let reading = 0;
  for (const book of books) {
    if (book.readingStatus === 'finished') {
      finished++;
      continue;
    }
    if (book.readingStatus === 'abandoned' || book.readingStatus === 'unread') continue;
    if (book.readingStatus === 'reading' || (book.progress?.[0] ?? 0) > 0) {
      reading++;
      if (!current || book.updatedAt > current.updatedAt) current = book;
    }
  }
  return { current, finished, reading };
}

export default function BetaDesk({ books, open }: { books: Book[]; open: (book: Book) => void }) {
  const _ = useTranslation();
  const [health, setHealth] = useState(false);
  const [pick, setPick] = useState<string>();
  const [vaultLocked, setVaultLocked] = useState(true);
  const [privateMeta] = useState(() => loadPrivateCollectionsMeta());
  const visibleBooks = useMemo(
    () =>
      filterVisibleBooks(books, {
        privateGroupIds: privateMeta.privateGroupIds,
        locked: vaultLocked,
      }),
    [books, privateMeta.privateGroupIds, vaultLocked],
  );
  useEffect(() => {
    if (privateMeta.privateGroupIds.length === 0 || !privateMeta.reLockOnBackground) return;
    return attachPrivateRelockListeners(() => setVaultLocked(true));
  }, [privateMeta.privateGroupIds.length, privateMeta.reLockOnBackground]);
  const [small, setSmall] = useState(() => {
    try {
      return localStorage.getItem('beta.compact') === 'yes';
    } catch {
      return false;
    }
  });
  const { current, finished, reading } = useMemo(() => shelfSummary(visibleBooks), [visibleBooks]);
  const book = (pick && visibleBooks.find((b) => b.hash === pick)) || current || visibleBooks[0];
  const [page, total] = book?.progress || [0, 0];
  const percent = total > 0 ? Math.min(100, Math.max(0, Math.round((page / total) * 100))) : 0;
  function shuffle() {
    const others = visibleBooks.filter((b) => b.hash !== book?.hash);
    const fresh = others.filter(
      (b) => !b.progress?.[0] && (!b.readingStatus || b.readingStatus === 'unread'),
    );
    const pool = fresh.length ? fresh : others;
    setPick(pool[Math.floor(Math.random() * pool.length)]?.hash);
  }
  return (
    <>
      <section className='beta-desk' aria-label='βeta E-Reader'>
        <div className='bd-bar'>
          <button
            type='button'
            aria-expanded={!small}
            disabled={!book}
            aria-label={small ? _('Expand current book') : _('Collapse current book')}
            onClick={() => {
              setSmall(!small);
              try {
                localStorage.setItem('beta.compact', small ? 'no' : 'yes');
              } catch {
                /* Session only */
              }
            }}
          >
            <PiBookOpenText className='bd-mark' size={26} aria-hidden />
            <span className='bd-logo'>
              βeta <em>E-Reader</em>
            </span>
            {book && (
              <PiCaretDown
                size={16}
                aria-hidden
                style={{ transform: small ? '' : 'rotate(180deg)' }}
              />
            )}
          </button>
          <button type='button' className='bd-health' onClick={() => setHealth(true)}>
            <PiHeartbeat size={22} aria-hidden />
            <span>{_('Health check')}</span>
          </button>
        </div>
        {!book && (
          <p role='status' className='text-base-content/75 px-1 pb-2 text-xs'>
            {_('Your shelf is empty. Import an EPUB or PDF to start reading and listening.')}
          </p>
        )}
        {!small && book && (
          <>
            <div className='bd-panel'>
              <button type='button' className='bd-current' onClick={() => open(book)}>
                <span className='bd-art' key={book.hash} aria-hidden='true'>
                  <BookCover book={book} mode='grid' coverFit='crop' showSpine />
                </span>
                <span className='bd-copy' key={'text-' + book.hash}>
                  <span className='bd-caption'>
                    {book === current ? _('Continue reading') : _('From your shelf')}
                  </span>
                  <strong dir='auto'>{book.title}</strong>
                  <span className='bd-by' dir='auto'>
                    {formatAuthors(book.author, book.primaryLanguage)}
                  </span>
                  {total > 0 && (
                    <span className='bd-progress'>
                      <progress value={percent} max={100} />
                      {percent}%
                    </span>
                  )}
                  <span className='bd-cta'>
                    {page > 0 ? _('Resume') : _('Open book')} <PiArrowRight size={17} aria-hidden />
                  </span>
                </span>
              </button>
            </div>
            <div className='bd-bottom'>
              <span aria-live='polite'>
                {reading} {_('reading')} · {finished} {_('finished')}
              </span>
              {privateMeta.privateGroupIds.length > 0 && (
                <button type='button' onClick={() => setVaultLocked((v) => !v)}>
                  {vaultLocked ? _('Unlock private') : _('Lock private')}
                </button>
              )}
              {visibleBooks.length > 1 && (
                <button
                  type='button'
                  onClick={pick && current ? () => setPick(undefined) : shuffle}
                >
                  {pick && current ? (
                    <PiArrowUUpLeft aria-hidden size={19} />
                  ) : (
                    <PiShuffle aria-hidden size={20} />
                  )}
                  {pick && current ? _('Back to current') : _('Surprise me')}
                </button>
              )}
            </div>
          </>
        )}
      </section>
      {health && <Health onClose={() => setHealth(false)} />}
    </>
  );
}
