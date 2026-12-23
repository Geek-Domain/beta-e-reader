'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  clearBookOcrCache,
  getEffectiveOcrText,
  getOcrPage,
  resetOcrPageToOriginal,
  runLocalOcr,
  saveOcrCorrection,
  searchBookOcr,
  type LocalOcrEngine,
  type LocalOcrPageResult,
} from '@/services/ocr/localOcr';
import { useTranslation } from '@/hooks/useTranslation';
import Dialog from '@/components/Dialog';
import { BoxedList } from '@/components/settings/primitives';

export const setLocalOcrDialogVisible = (visible: boolean) => {
  const dialog = document.getElementById('local_ocr_window');
  if (dialog) {
    dialog.dispatchEvent(new CustomEvent('setLocalOcrVisibility', { detail: { visible } }));
  }
};

interface LocalOcrPanelProps {
  bookHash: string;
  pageIndex: number;
  pageImageAltText?: string;
  engine?: LocalOcrEngine;
  onUseForSpeech?: (text: string) => void;
}

export const LocalOcrContent: React.FC<LocalOcrPanelProps> = ({
  bookHash,
  pageIndex,
  pageImageAltText,
  engine,
  onUseForSpeech,
}) => {
  const _ = useTranslation();
  const [entry, setEntry] = useState<LocalOcrPageResult | undefined>(() =>
    getOcrPage(bookHash, pageIndex),
  );
  const [draft, setDraft] = useState(() => getEffectiveOcrText(getOcrPage(bookHash, pageIndex)));
  const [progress, setProgress] = useState(0);
  const [running, setRunning] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const stored = getOcrPage(bookHash, pageIndex);
    setEntry(stored);
    setDraft(getEffectiveOcrText(stored));
  }, [bookHash, pageIndex]);

  const handleRunOcr = async () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setRunning(true);
    setProgress(0);
    setStatusMessage('');
    try {
      const result = await runLocalOcr({
        bookHash,
        pageIndex,
        pageImageAltText,
        signal: controller.signal,
        onProgress: setProgress,
        engine,
      });
      setEntry(result);
      setDraft(getEffectiveOcrText(result));
      setStatusMessage(_('Local OCR complete. No page data left this device.'));
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') {
        setStatusMessage(_('Local OCR cancelled.'));
      } else {
        setStatusMessage(_('Local OCR failed. Original page remains unchanged.'));
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setRunning(false);
      }
    }
  };

  const handleCancel = () => {
    abortRef.current?.abort();
  };

  const handleSaveCorrection = () => {
    const updated = saveOcrCorrection(bookHash, pageIndex, draft);
    if (updated) {
      setEntry(updated);
      setStatusMessage(_('OCR correction saved on this device.'));
    }
  };

  const handleRecoverOriginal = () => {
    const reverted = resetOcrPageToOriginal(bookHash, pageIndex);
    setEntry(reverted ?? undefined);
    setDraft(getEffectiveOcrText(reverted ?? undefined));
    setStatusMessage(_('Restored original unmodified recognition.'));
  };

  const handleDeleteCache = () => {
    clearBookOcrCache(bookHash);
    setEntry(undefined);
    setDraft('');
    setStatusMessage(_('Deleted local OCR cache for this book.'));
  };

  const searchHits = searchQuery.trim() ? searchBookOcr(bookHash, searchQuery) : [];

  return (
    <div className='space-y-4 pb-4 text-sm'>
      <p className='text-base-content/75 text-xs'>
        {_(
          'Runs strictly on this device. Original PDF pages stay unmodified and zero page images or text are uploaded.',
        )}
      </p>

      <div className='flex flex-wrap items-center gap-2'>
        <button
          type='button'
          className='btn btn-primary btn-sm min-h-11'
          disabled={running}
          onClick={handleRunOcr}
        >
          {entry ? _('Retry local OCR') : _('Run local OCR on page')}
        </button>
        {running && (
          <button type='button' className='btn btn-outline btn-sm min-h-11' onClick={handleCancel}>
            {_('Cancel OCR')}
          </button>
        )}
        {entry && (
          <>
            <button
              type='button'
              className='btn btn-ghost btn-sm min-h-11'
              onClick={handleRecoverOriginal}
            >
              {_('Recover original')}
            </button>
            <button
              type='button'
              className='btn btn-ghost btn-sm text-error min-h-11'
              onClick={handleDeleteCache}
            >
              {_('Delete OCR cache')}
            </button>
          </>
        )}
      </div>

      {running && (
        <div className='space-y-1 text-xs'>
          <span>{_('Recognising text on page {{page}}...', { page: pageIndex + 1 })}</span>
          <progress className='progress progress-primary w-full' value={progress} max={100} />
        </div>
      )}

      {entry && (
        <div className='grid grid-cols-1 gap-3 md:grid-cols-2'>
          <BoxedList title={_('Scanned Page Summary')} innerClassName='p-3 text-xs space-y-1'>
            <p>
              {_('Page')}: {pageIndex + 1}
            </p>
            <p>
              {_('Confidence')}: {Math.round(entry.confidence * 100)}% · {entry.columnsDetected}{' '}
              {_('col')} · {entry.rotationDeg}° · {entry.langHint}
            </p>
            {entry.uncertain && (
              <p role='status' className='badge badge-warning badge-sm mt-1'>
                {_('Low confidence scan — please review text')}
              </p>
            )}
          </BoxedList>

          <BoxedList title={_('Recognised & Editable Text')} innerClassName='p-3 space-y-2'>
            <textarea
              aria-label={_('Recognised page text')}
              className='textarea textarea-bordered w-full text-xs'
              rows={5}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <div className='flex flex-wrap gap-2'>
              <button
                type='button'
                className='btn btn-secondary btn-xs min-h-11'
                onClick={handleSaveCorrection}
              >
                {_('Save correction')}
              </button>
              {onUseForSpeech && draft.trim() && (
                <button
                  type='button'
                  className='btn btn-outline btn-xs min-h-11'
                  onClick={() => onUseForSpeech(draft)}
                >
                  {_('Read recognised text aloud')}
                </button>
              )}
            </div>
          </BoxedList>
        </div>
      )}

      <BoxedList title={_('Search OCR Cache')} innerClassName='p-3 space-y-2'>
        <input
          type='search'
          aria-label={_('Search OCR recognised pages')}
          placeholder={_('Search recognised text in this book...')}
          className='input input-bordered input-sm min-h-11 w-full text-xs'
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
        />
        {searchHits.length > 0 && (
          <ul className='space-y-1 text-xs'>
            {searchHits.map((hit) => (
              <li key={hit.pageIndex}>
                <strong>
                  {_('Page')} {hit.pageIndex + 1}:
                </strong>{' '}
                {hit.snippet}
              </li>
            ))}
          </ul>
        )}
      </BoxedList>

      {statusMessage && (
        <p role='status' className='text-base-content/75 text-xs'>
          {statusMessage}
        </p>
      )}
    </div>
  );
};

export const LocalOcrDialog: React.FC<LocalOcrPanelProps> = (props) => {
  const _ = useTranslation();
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    const el = document.getElementById('local_ocr_window');
    const handler = (event: CustomEvent) => setIsOpen(Boolean(event.detail?.visible));
    el?.addEventListener('setLocalOcrVisibility', handler as EventListener);
    return () => el?.removeEventListener('setLocalOcrVisibility', handler as EventListener);
  }, []);

  return (
    <Dialog
      id='local_ocr_window'
      isOpen={isOpen}
      title={_('Local OCR (Offline)')}
      onClose={() => setIsOpen(false)}
      boxClassName='sm:w-[640px]! sm:max-w-[92vw]!'
      contentClassName='px-4! sm:px-6!'
    >
      {isOpen && <LocalOcrContent {...props} />}
    </Dialog>
  );
};

export default LocalOcrDialog;
