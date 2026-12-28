'use client';

import React, { useEffect, useRef, useState } from 'react';
import {
  clearBookOcrCache,
  getEffectiveOcrText,
  getOcrPage,
  getPreferredOcrLang,
  OCR_LANGUAGE_CATALOG,
  resetOcrPageToOriginal,
  runLocalOcr,
  saveOcrCorrection,
  searchBookOcr,
  setPreferredOcrLang,
  type LocalOcrEngine,
  type LocalOcrPageResult,
} from '@/services/ocr/localOcr';
import { BackgroundOcrQueue, type BackgroundOcrProgress } from '@/services/ocr/ocrQueue';
import {
  deleteNativeOcrLanguage,
  downloadNativeOcrLanguage,
  listNativeOcrLanguages,
  type NativeOcrLanguagePack,
} from '@/utils/tauriPdfBridge';
import type { OsPlatform } from '@/types/system';
import { useTranslation } from '@/hooks/useTranslation';
import Dialog from '@/components/Dialog';
import { BoxedList } from '@/components/settings/primitives';

const formatOcrError = (err: unknown, fallback: string): string => {
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (typeof err === 'string' && err.trim()) return err.trim();
  return fallback;
};

export const setLocalOcrDialogVisible = (visible: boolean) => {
  const dialog = document.getElementById('local_ocr_window');
  if (dialog) {
    dialog.dispatchEvent(new CustomEvent('setLocalOcrVisibility', { detail: { visible } }));
  }
};

interface LocalOcrPanelProps {
  bookHash: string;
  pageIndex: number;
  totalPages?: number;
  osPlatform?: OsPlatform;
  pageImageAltText?: string;
  engine?: LocalOcrEngine;
  autoBackgroundOcr?: boolean;
  onToggleAutoBackgroundOcr?: (enabled: boolean) => void;
  onUseForSpeech?: (text: string) => void;
}

export const LocalOcrContent: React.FC<LocalOcrPanelProps> = ({
  bookHash,
  pageIndex,
  totalPages = 0,
  osPlatform,
  pageImageAltText,
  engine,
  autoBackgroundOcr = true,
  onToggleAutoBackgroundOcr,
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
  const [selectedLang, setSelectedLang] = useState(() => getPreferredOcrLang());
  const [packsOpen, setPacksOpen] = useState(false);
  const [installedPacks, setInstalledPacks] = useState<NativeOcrLanguagePack[]>([
    { code: 'eng', sizeBytes: 0, bundled: true },
  ]);
  const [busyPack, setBusyPack] = useState<string | null>(null);
  const [queueProgress, setQueueProgress] = useState<BackgroundOcrProgress | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const queueRef = useRef<BackgroundOcrQueue | null>(null);

  useEffect(() => {
    const stored = getOcrPage(bookHash, pageIndex);
    setEntry(stored);
    setDraft(getEffectiveOcrText(stored));
  }, [bookHash, pageIndex]);

  useEffect(() => {
    let cancelled = false;
    void listNativeOcrLanguages(osPlatform).then((packs) => {
      if (!cancelled && packs.length > 0) setInstalledPacks(packs);
    });
    return () => {
      cancelled = true;
    };
  }, [osPlatform]);

  useEffect(() => () => queueRef.current?.abort(), []);

  const installedCodes = new Set(installedPacks.map((p) => p.code));

  const handleLangChange = (value: string) => {
    setSelectedLang(value);
    setPreferredOcrLang(value);
  };

  const handleDownloadPack = async (code: string) => {
    setBusyPack(code);
    setStatusMessage('');
    try {
      const pack = await downloadNativeOcrLanguage(code, osPlatform);
      setInstalledPacks((prev) => [...prev.filter((p) => p.code !== pack.code), pack]);
      setStatusMessage(_('Installed {{lang}} offline OCR pack.', { lang: code }));
    } catch (err) {
      setStatusMessage(formatOcrError(err, _('Failed to download OCR language pack.')));
    } finally {
      setBusyPack(null);
    }
  };

  const handleDeletePack = async (code: string) => {
    setBusyPack(code);
    setStatusMessage('');
    try {
      await deleteNativeOcrLanguage(code, osPlatform);
      setInstalledPacks((prev) => prev.filter((p) => p.code !== code));
      if (selectedLang.split('+').includes(code)) {
        handleLangChange('eng');
      }
      setStatusMessage(_('Removed {{lang}} OCR pack.', { lang: code }));
    } catch (err) {
      setStatusMessage(formatOcrError(err, _('Failed to remove OCR pack.')));
    } finally {
      setBusyPack(null);
    }
  };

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
        langHint: selectedLang,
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
        setStatusMessage(
          formatOcrError(error, _('Local OCR failed. Original page remains unchanged.')),
        );
      }
    } finally {
      if (abortRef.current === controller) {
        abortRef.current = null;
        setRunning(false);
      }
    }
  };

  const handleStartBackgroundQueue = () => {
    if (totalPages <= 0) return;
    queueRef.current?.abort();
    const queue = new BackgroundOcrQueue({
      totalPages,
      initialPage: pageIndex,
      yieldMs: 250,
      isPageCached: (p) => Boolean(getOcrPage(bookHash, p)),
      isPageScanned: async () => true,
      runPageOcr: async (p, signal) => {
        const res = await runLocalOcr({
          bookHash,
          pageIndex: p,
          langHint: selectedLang,
          signal,
          engine,
        });
        if (p === pageIndex) {
          setEntry(res);
          setDraft(getEffectiveOcrText(res));
        }
      },
      onProgress: setQueueProgress,
    });
    queueRef.current = queue;
    void queue.start();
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
        <label className='flex items-center gap-2 text-xs'>
          <span className='opacity-75'>{_('Language')}</span>
          <input
            type='text'
            aria-label={_('Active OCR language')}
            list='ocr-lang-options'
            className='input input-bordered input-xs h-9 w-28 text-xs'
            value={selectedLang}
            onChange={(e) => handleLangChange(e.target.value)}
            placeholder='eng or eng+fra'
          />
          <datalist id='ocr-lang-options'>
            {installedPacks.map((p) => (
              <option key={p.code} value={p.code} />
            ))}
          </datalist>
        </label>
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

      {totalPages > 0 && (
        <BoxedList title={_('Background Book OCR')} innerClassName='p-3 space-y-2 text-xs'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <div className='flex flex-wrap gap-2'>
              {(!queueProgress ||
                queueProgress.state === 'idle' ||
                queueProgress.state === 'done' ||
                queueProgress.state === 'error') && (
                <button
                  type='button'
                  className='btn btn-xs btn-outline min-h-9'
                  onClick={handleStartBackgroundQueue}
                >
                  {_('Start Background OCR')}
                </button>
              )}
              {queueProgress?.state === 'running' && (
                <button
                  type='button'
                  className='btn btn-xs btn-outline min-h-9'
                  onClick={() => queueRef.current?.pause()}
                >
                  {_('Pause')}
                </button>
              )}
              {queueProgress?.state === 'paused' && (
                <button
                  type='button'
                  className='btn btn-xs btn-primary min-h-9'
                  onClick={() => queueRef.current?.resume()}
                >
                  {_('Resume')}
                </button>
              )}
              {queueProgress &&
                (queueProgress.state === 'running' || queueProgress.state === 'paused') && (
                  <button
                    type='button'
                    className='btn btn-xs btn-ghost min-h-9'
                    onClick={() => queueRef.current?.abort()}
                  >
                    {_('Stop')}
                  </button>
                )}
            </div>
            {onToggleAutoBackgroundOcr && (
              <label className='flex cursor-pointer items-center gap-2'>
                <input
                  type='checkbox'
                  className='toggle toggle-xs'
                  checked={autoBackgroundOcr}
                  onChange={(e) => onToggleAutoBackgroundOcr(e.target.checked)}
                />
                <span>{_('Auto-OCR scanned PDFs')}</span>
              </label>
            )}
          </div>
          {queueProgress && queueProgress.state !== 'idle' && (
            <p className='opacity-75'>
              {_('{{done}} / {{total}} pages processed ({{state}})', {
                done: queueProgress.completed,
                total: queueProgress.total,
                state: queueProgress.state,
              })}
              {queueProgress.error ? ` · ${queueProgress.error}` : ''}
            </p>
          )}
        </BoxedList>
      )}

      <BoxedList title={_('Offline Language Packs')} innerClassName='p-3 space-y-2 text-xs'>
        {osPlatform === 'ios' ? (
          <p className='text-base-content/75 leading-relaxed'>
            {_(
              'Apple Vision offline OCR is built into iOS — supported languages ({{count}}) run locally on the Neural Engine with no downloads needed.',
              { count: installedPacks.length },
            )}
          </p>
        ) : (
          <>
            <button
              type='button'
              className='btn btn-xs btn-ghost w-full justify-between'
              onClick={() => setPacksOpen((v) => !v)}
            >
              <span>
                {_('{{count}} installed (supports combos like eng+fra)', {
                  count: installedPacks.length,
                })}
              </span>
              <span>{packsOpen ? _('Hide') : _('Manage')}</span>
            </button>
            {packsOpen && (
              <div className='max-h-52 space-y-1.5 overflow-y-auto pt-1'>
                {OCR_LANGUAGE_CATALOG.map((item) => {
                  const isInstalled = installedCodes.has(item.code);
                  const isBusy = busyPack === item.code;
                  return (
                    <div
                      key={item.code}
                      className='border-base-content/10 flex items-center justify-between gap-2 rounded border px-2 py-1.5'
                    >
                      <div>
                        <span className='font-medium'>{item.label}</span>{' '}
                        <span className='opacity-60'>
                          ({item.code} · {item.approxMb})
                        </span>
                      </div>
                      <div className='flex items-center gap-1'>
                        {isInstalled ? (
                          <>
                            <button
                              type='button'
                              className='btn btn-xs btn-ghost'
                              onClick={() => handleLangChange(item.code)}
                            >
                              {_('Use')}
                            </button>
                            {item.code !== 'eng' && (
                              <button
                                type='button'
                                className='btn btn-xs btn-ghost text-error'
                                disabled={isBusy}
                                onClick={() => void handleDeletePack(item.code)}
                              >
                                {_('Remove')}
                              </button>
                            )}
                          </>
                        ) : (
                          <button
                            type='button'
                            className='btn btn-xs btn-outline'
                            disabled={isBusy || osPlatform !== 'android'}
                            onClick={() => void handleDownloadPack(item.code)}
                          >
                            {isBusy ? _('Downloading...') : _('Download')}
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </>
        )}
      </BoxedList>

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
