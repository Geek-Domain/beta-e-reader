import React, { useEffect, useRef } from 'react';
import clsx from 'clsx';
import { MdGraphicEq } from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import { formatBytes } from '@/utils/book';
import { DAILY_QUOTA_EXCEEDED } from '@/services/tts/providers/types';
import DownloadBadge from './DownloadBadge';
import type { UseTTSDownloadsResult } from '@/app/reader/hooks/useTTSDownloads';

interface TTSChaptersViewProps {
  downloads: UseTTSDownloadsResult;
  activeSectionIndex: number | null;
  isEink: boolean;
}

const formatDownloadError = (
  error: string | undefined,
  _: ReturnType<typeof useTranslation>,
): string => {
  if (!error) return _('Download failed');
  if (error === DAILY_QUOTA_EXCEEDED) return _('Quota Exceeded');
  if (
    error === 'KOKORO_ENGLISH_ONLY' ||
    error === 'PERSONAL_VOICE_ENGLISH_ONLY' ||
    error === 'SUPERTONIC_ENGLISH_ONLY'
  ) {
    return _('This offline voice supports English passages only');
  }
  if (error === 'VOICE_MEMORY_LIMIT') {
    return _('Device memory ran low for this voice; switch to Supertonic or Edge TTS');
  }
  if (error === 'PERSONAL_VOICE_UNSUPPORTED_DEVICE' || error === 'VOICE_RUNTIME_UNAVAILABLE') {
    return _('This voice is not supported on this device');
  }
  if (/enospc|storage|disk|space|quota/i.test(error)) {
    return _('Not enough free storage to finish downloading');
  }
  if (/corrupt|checksum|sha|zip|invalid|verify/i.test(error)) {
    return _('Downloaded voice data is incomplete or corrupted');
  }
  if (/offline|network|timeout|websocket|429|fetch/i.test(error)) {
    return _('Connection interrupted; tap retry when back online');
  }
  return _('Download failed: {{reason}}', { reason: error });
};
// Downloading a chapter queues it on the persistent per-book download queue
// (Spotify-style: tapping a queued chapter removes it from the queue, tapping
// a partial/failed one resumes it); the badge reflects the queue row on top
// of what is already cached on the device.
const TTSChaptersView: React.FC<TTSChaptersViewProps> = ({
  downloads,
  activeSectionIndex,
  isEink,
}) => {
  const _ = useTranslation();
  const {
    chapters,
    statusOf,
    items,
    itemFor,
    downloadChapter,
    downloadAll,
    cancelChapter,
    cancelAll,
    clearDownloads,
    cacheBytes,
    statuses,
    clearing,
  } = downloads;

  const completeCount = chapters.filter((c) => statusOf(c) === 'complete').length;
  const anyIncomplete = completeCount < chapters.length;
  const queueCount = items.length;
  const hasExplicitDownloads = [...statuses.values()].some(
    (status) => status.pinned || status.active,
  );

  const activeRowRef = useRef<HTMLDivElement | null>(null);

  // Opening the list jumps straight to the currently playing chapter so the
  // current and next chapters are in view without manual scrolling.
  useEffect(() => {
    activeRowRef.current?.scrollIntoView?.({ behavior: 'instant', block: 'start' });
  }, []);

  if (!downloads.supported) {
    return (
      <p className='px-2 py-4 text-sm' role='status'>
        {_('Chapter audio downloads are unavailable for this voice. Use Read Aloud instead.')}
      </p>
    );
  }

  return (
    <div className='flex w-full flex-col pb-4'>
      <div className='flex items-center justify-between gap-2 px-2 py-1'>
        <span className='text-base-content/60 text-sm sm:text-xs'>
          {_('{{done}} of {{total}} chapters offline', {
            done: completeCount,
            total: chapters.length,
          })}
          {cacheBytes > 0 ? ` · ${formatBytes(cacheBytes)}` : ''}
        </span>
        <div className='flex shrink-0 items-center gap-2'>
          {hasExplicitDownloads && (
            <button
              type='button'
              className='touch-target text-base-content/70 shrink-0 text-sm font-medium disabled:opacity-40 sm:text-xs'
              disabled={clearing}
              onClick={() => void clearDownloads()}
            >
              {_('Clear all')}
            </button>
          )}
          {queueCount > 0 ? (
            <button
              type='button'
              className='touch-target text-primary shrink-0 text-sm font-medium sm:text-xs'
              disabled={clearing}
              onClick={cancelAll}
            >
              {_('Cancel all ({{count}})', { count: queueCount })}
            </button>
          ) : (
            <button
              type='button'
              className='touch-target text-primary shrink-0 text-sm font-medium disabled:opacity-40 sm:text-xs'
              disabled={!anyIncomplete || clearing}
              onClick={() => void downloadAll()}
            >
              {_('Download all')}
            </button>
          )}
        </div>
      </div>

      <div className='flex w-full flex-col'>
        {chapters.map((chapter) => {
          const status = statusOf(chapter);
          const item = itemFor(chapter);
          const isActive = item?.status === 'in_progress';
          const isQueued = item?.status === 'pending';
          const isFailed = item?.status === 'failed';
          const isPlaying =
            activeSectionIndex !== null &&
            activeSectionIndex >= chapter.startSection &&
            activeSectionIndex < chapter.endSection;
          const subtitle =
            item?.status === 'in_progress'
              ? _('Downloading {{done}}/{{total}}', { done: item.done, total: item.total })
              : item?.status === 'pending'
                ? _('Waiting…')
                : item?.status === 'failed'
                  ? formatDownloadError(item.error, _)
                  : status === 'complete'
                    ? _('Downloaded')
                    : status === 'partial'
                      ? _('Partly downloaded')
                      : null;

          return (
            <div
              key={chapter.key}
              ref={isPlaying ? activeRowRef : undefined}
              className='flex w-full items-center gap-3 rounded-lg px-2 py-2'
              style={{ paddingInlineStart: `${8 + chapter.depth * 14}px` }}
            >
              <div className='flex min-w-0 flex-1 flex-col'>
                <div className='flex items-center gap-1.5'>
                  {isPlaying && (
                    <MdGraphicEq
                      className={isEink ? 'text-base-content' : 'text-primary'}
                      aria-label={_('Now playing')}
                    />
                  )}
                  <span
                    className={clsx(
                      'line-clamp-1 text-base sm:text-sm',
                      isPlaying && 'font-semibold',
                    )}
                  >
                    {chapter.label}
                  </span>
                  {downloads.skippedChapterKeys?.has(chapter.key) && (
                    <span className='border-base-content/20 shrink-0 rounded border px-1.5 py-0.5 text-[10px] opacity-70'>
                      {_('Auto-skipped')}
                    </span>
                  )}
                </div>
                {subtitle && (
                  <span className='text-base-content/60 line-clamp-1 text-xs tabular-nums'>
                    {subtitle}
                  </span>
                )}
              </div>
              <DownloadBadge
                status={status}
                active={isActive}
                queued={isQueued}
                failed={isFailed}
                progress={
                  item?.status === 'in_progress' && item.total > 0 ? item.done / item.total : 0
                }
                isEink={isEink}
                chapterLabel={chapter.label}
                disabled={clearing}
                onDownload={() => void downloadChapter(chapter)}
                onCancel={() => cancelChapter(chapter)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
};

export default TTSChaptersView;
