import React from 'react';
import {
  MdClose,
  MdPause,
  MdPlayArrow,
  MdSkipNext,
  MdSkipPrevious,
  MdForward10,
  MdReplay10,
} from 'react-icons/md';
import { useTranslation } from '@/hooks/useTranslation';
import type { SilenceTrimMode } from '@/services/tts/pcm';

interface CommuteModeOverlayProps {
  bookTitle: string;
  chapterTitle: string;
  isPlaying: boolean;
  rate: number;
  sleepLabel?: string;
  silenceTrimMode: SilenceTrimMode;
  onTogglePlay: () => void;
  onPrevSentence: () => void;
  onNextSentence: () => void;
  onPrevChapter: () => void;
  onNextChapter: () => void;
  onCycleRate: () => void;
  onExtendSleep5m: () => void;
  onToggleChapterEnd: () => void;
  onCycleSilenceTrim: () => void;
  onExit: () => void;
}

const TRIM_LABELS: Record<SilenceTrimMode, string> = {
  off: 'Pauses: Normal',
  gentle: 'Pauses: Gentle',
  podcast: 'Pauses: Podcast',
};

const CommuteModeOverlay: React.FC<CommuteModeOverlayProps> = ({
  bookTitle,
  chapterTitle,
  isPlaying,
  rate,
  sleepLabel,
  silenceTrimMode,
  onTogglePlay,
  onPrevSentence,
  onNextSentence,
  onPrevChapter,
  onNextChapter,
  onCycleRate,
  onExtendSleep5m,
  onToggleChapterEnd,
  onCycleSilenceTrim,
  onExit,
}) => {
  const _ = useTranslation();

  return (
    <div
      role='dialog'
      aria-label={_('Commute Mode')}
      data-capture-blocking-overlay='true'
      className='fixed inset-0 z-[120] flex flex-col justify-between bg-neutral-950 px-5 py-6 text-neutral-50'
    >
      <div className='flex items-start justify-between gap-4'>
        <div className='min-w-0'>
          <p className='text-xs font-semibold uppercase tracking-widest text-emerald-400'>
            {_('Commute Mode')}
          </p>
          <h2 className='truncate text-xl font-bold'>{bookTitle}</h2>
          <p className='truncate text-sm text-neutral-300'>{chapterTitle}</p>
        </div>
        <button
          type='button'
          aria-label={_('Exit Commute Mode')}
          className='flex h-14 w-14 shrink-0 items-center justify-center rounded-full bg-neutral-800 text-neutral-100 active:bg-neutral-700'
          onClick={onExit}
        >
          <MdClose className='size-7' />
        </button>
      </div>

      <div className='flex flex-col items-center gap-6'>
        <div className='flex w-full max-w-md items-center justify-between gap-3'>
          <button
            type='button'
            aria-label={_('Previous sentence')}
            className='flex h-20 w-20 items-center justify-center rounded-2xl bg-neutral-800 text-neutral-50 active:bg-neutral-700'
            onClick={onPrevSentence}
          >
            <MdReplay10 className='size-10' />
          </button>

          <button
            type='button'
            aria-label={isPlaying ? _('Pause') : _('Play')}
            className='flex h-28 w-28 items-center justify-center rounded-full bg-emerald-500 text-neutral-950 shadow-lg active:bg-emerald-400'
            onClick={onTogglePlay}
          >
            {isPlaying ? <MdPause className='size-16' /> : <MdPlayArrow className='size-16' />}
          </button>

          <button
            type='button'
            aria-label={_('Next sentence')}
            className='flex h-20 w-20 items-center justify-center rounded-2xl bg-neutral-800 text-neutral-50 active:bg-neutral-700'
            onClick={onNextSentence}
          >
            <MdForward10 className='size-10' />
          </button>
        </div>

        <div className='grid w-full max-w-md grid-cols-2 gap-3'>
          <button
            type='button'
            className='flex min-h-16 items-center justify-center gap-2 rounded-2xl bg-neutral-900 px-4 text-base font-semibold text-neutral-100 active:bg-neutral-800'
            onClick={onPrevChapter}
          >
            <MdSkipPrevious className='size-6' />
            {_('Prev Ch.')}
          </button>
          <button
            type='button'
            className='flex min-h-16 items-center justify-center gap-2 rounded-2xl bg-neutral-900 px-4 text-base font-semibold text-neutral-100 active:bg-neutral-800'
            onClick={onNextChapter}
          >
            {_('Next Ch.')}
            <MdSkipNext className='size-6' />
          </button>
        </div>
      </div>

      <div className='grid w-full max-w-md grid-cols-2 gap-2.5 self-center'>
        <button
          type='button'
          className='min-h-14 rounded-xl bg-neutral-800 px-3 text-sm font-semibold text-neutral-100 active:bg-neutral-700'
          onClick={onCycleRate}
        >
          {_('Speed')}: {rate.toFixed(2).replace(/\.00$/, '')}×
        </button>
        <button
          type='button'
          className='min-h-14 rounded-xl bg-neutral-800 px-3 text-sm font-semibold text-neutral-100 active:bg-neutral-700'
          onClick={onCycleSilenceTrim}
        >
          {_(TRIM_LABELS[silenceTrimMode])}
        </button>
        <button
          type='button'
          className='min-h-14 rounded-xl bg-neutral-800 px-3 text-sm font-semibold text-neutral-100 active:bg-neutral-700'
          onClick={onExtendSleep5m}
        >
          {sleepLabel ? `${sleepLabel} (+5m)` : _('Sleep +5m')}
        </button>
        <button
          type='button'
          className='min-h-14 rounded-xl bg-neutral-800 px-3 text-sm font-semibold text-neutral-100 active:bg-neutral-700'
          onClick={onToggleChapterEnd}
        >
          {_('End of Chapter')}
        </button>
      </div>
    </div>
  );
};

export default CommuteModeOverlay;
