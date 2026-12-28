import React, { useCallback, useEffect, useRef, useState } from 'react';
import { MdChevronLeft, MdChevronRight, MdClose } from 'react-icons/md';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useBookDataStore } from '@/store/bookDataStore';
import { useBookProgress } from '@/store/readerProgressStore';
import { useReaderStore } from '@/store/readerStore';
import { useThemeStore } from '@/store/themeStore';
import { saveViewSettings } from '@/helpers/settings';
import { OCR_UPDATED_EVENT } from '@/services/ocr/localOcr';
import {
  extractPdfPageForReflow,
  invalidatePdfReflowCache,
  type PdfReflowPage,
} from '@/services/pdf/pdfReflow';
import { setLocalOcrDialogVisible } from '@/components/ocr/LocalOcrPanel';
import type { FoliateView } from '@/types/view';
import type { Insets } from '@/types/misc';

const LINE_HEIGHT_PRESETS = [1.4, 1.6, 1.85];
const MARGIN_PRESETS: Array<{ label: string; px: number }> = [
  { label: 'Compact', px: 16 },
  { label: 'Standard', px: 28 },
  { label: 'Wide', px: 44 },
];

interface PdfReflowOverlayProps {
  bookKey: string;
  viewRef: React.MutableRefObject<FoliateView | null>;
  gridInsets?: Insets;
}

const PdfReflowOverlay: React.FC<PdfReflowOverlayProps> = ({ bookKey, viewRef, gridInsets }) => {
  const _ = useTranslation();
  const { envConfig } = useEnv();
  const { getBookData } = useBookDataStore();
  const { getViewSettings, setViewSettings } = useReaderStore();
  const { themeCode } = useThemeStore();
  const progress = useBookProgress(bookKey);

  const bookData = getBookData(bookKey);
  const viewSettings = getViewSettings(bookKey);
  const bookDoc = bookData?.bookDoc;
  const bookHash = bookData?.book?.hash ?? '';
  const totalPages = bookDoc?.sections?.length ?? 0;
  const currentPage = Math.max(
    0,
    Math.min(progress?.section?.current ?? 0, Math.max(0, totalPages - 1)),
  );

  const [pageData, setPageData] = useState<PdfReflowPage | null>(null);
  const [loading, setLoading] = useState(false);
  const [ocrTick, setOcrTick] = useState(0);
  const touchStartX = useRef<number | null>(null);
  const touchStartY = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const fontSize = Math.max(12, Math.min(34, viewSettings?.defaultFontSize ?? 18));
  const lineHeight = viewSettings?.lineHeight ?? 1.6;
  const marginX = viewSettings?.marginLeftPx ?? 28;

  const isDark = themeCode.isDarkMode;
  const palette = themeCode.palette;

  const applySetting = useCallback(
    (patch: Partial<NonNullable<typeof viewSettings>>) => {
      if (!viewSettings) return;
      const next = { ...viewSettings, ...patch };
      setViewSettings(bookKey, next);
      void saveViewSettings(
        envConfig,
        bookKey,
        Object.keys(patch)[0] as keyof typeof next,
        next[Object.keys(patch)[0] as keyof typeof next],
        false,
        false,
      );
    },
    [bookKey, envConfig, setViewSettings, viewSettings],
  );

  const updateSettingsBatch = useCallback(
    (patch: Record<string, unknown>) => {
      if (!viewSettings) return;
      const next = { ...viewSettings, ...patch };
      setViewSettings(bookKey, next);
      for (const [k, v] of Object.entries(patch)) {
        void saveViewSettings(envConfig, bookKey, k as keyof typeof next, v as never, false, false);
      }
    },
    [bookKey, envConfig, setViewSettings, viewSettings],
  );

  useEffect(() => {
    const onOcrUpdated = (ev: Event) => {
      const detail = (ev as CustomEvent<{ bookHash?: string; pageIndex?: number }>).detail;
      if (!detail || detail.bookHash === bookHash) {
        invalidatePdfReflowCache(bookHash, detail?.pageIndex);
        setOcrTick((t) => t + 1);
      }
    };
    window.addEventListener(OCR_UPDATED_EVENT, onOcrUpdated);
    return () => window.removeEventListener(OCR_UPDATED_EVENT, onOcrUpdated);
  }, [bookHash]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void extractPdfPageForReflow({
      bookDoc,
      bookHash,
      pageIndex: currentPage,
    }).then((result) => {
      if (cancelled) return;
      setPageData(result);
      setLoading(false);
      scrollRef.current?.scrollTo({ top: 0 });
    });
    return () => {
      cancelled = true;
    };
  }, [bookDoc, bookHash, currentPage, ocrTick]);

  const goToPage = useCallback(
    (target: number) => {
      if (totalPages <= 0) return;
      const clamped = Math.max(0, Math.min(target, totalPages - 1));
      if (clamped === currentPage) return;
      void viewRef.current?.goTo(clamped);
    },
    [currentPage, totalPages, viewRef],
  );

  const cycleLineHeight = () => {
    const idx = LINE_HEIGHT_PRESETS.findIndex((v) => Math.abs(v - lineHeight) < 0.08);
    const next = LINE_HEIGHT_PRESETS[(idx + 1) % LINE_HEIGHT_PRESETS.length]!;
    applySetting({ lineHeight: next });
  };

  const cycleMargins = () => {
    const idx = MARGIN_PRESETS.findIndex((m) => Math.abs(m.px - marginX) < 6);
    const next = MARGIN_PRESETS[(idx + 1) % MARGIN_PRESETS.length]!;
    updateSettingsBatch({ marginLeftPx: next.px, marginRightPx: next.px });
  };

  const activeMarginLabel =
    MARGIN_PRESETS.find((m) => Math.abs(m.px - marginX) < 6)?.label ?? 'Custom';

  const onTouchStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    if (!t) return;
    touchStartX.current = t.clientX;
    touchStartY.current = t.clientY;
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    if (touchStartX.current === null || touchStartY.current === null) return;
    const t = e.changedTouches[0];
    if (!t) return;
    const dx = t.clientX - touchStartX.current;
    const dy = t.clientY - touchStartY.current;
    touchStartX.current = null;
    touchStartY.current = null;
    if (Math.abs(dx) < 56 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
    // Right-to-left swipe advances to next page; left-to-right returns to previous.
    if (dx < 0) goToPage(currentPage + 1);
    else goToPage(currentPage - 1);
  };

  if (bookData?.book?.format !== 'PDF' || !viewSettings?.pdfReflowMode) {
    return null;
  }

  const sourceLabel =
    pageData?.source === 'ocr' ? _('OCR') : pageData?.source === 'empty' ? _('Scanned') : _('Text');

  return (
    <div
      role='dialog'
      aria-label={_('PDF Reflow Mode')}
      data-capture-blocking-overlay='true'
      className='absolute inset-0 z-30 flex flex-col'
      style={{
        backgroundColor: palette['base-100'] || (isDark ? '#141414' : '#fbfbf8'),
        color: palette['base-content'] || (isDark ? '#ecece6' : '#1f1f1b'),
        paddingTop: gridInsets?.top ? `${gridInsets.top}px` : 'env(safe-area-inset-top, 0px)',
        paddingBottom: gridInsets?.bottom
          ? `${gridInsets.bottom}px`
          : 'env(safe-area-inset-bottom, 0px)',
      }}
      onTouchStart={onTouchStart}
      onTouchEnd={onTouchEnd}
    >
      <div className='border-base-content/15 flex items-center justify-between gap-2 border-b px-3 py-2 text-xs'>
        <div className='flex items-center gap-1.5'>
          <span className='font-medium'>{_('Reflow')}</span>
          <span className='border-base-content/25 rounded-full border px-2 py-0.5 text-[11px] opacity-80'>
            {sourceLabel}
          </span>
          <span className='opacity-75'>
            {currentPage + 1} / {Math.max(1, totalPages)}
          </span>
        </div>
        <div className='flex items-center gap-1'>
          <button
            type='button'
            className='btn btn-xs btn-ghost border-base-content/20 border'
            aria-label={_('Decrease font size')}
            onClick={() => applySetting({ defaultFontSize: Math.max(12, fontSize - 2) })}
          >
            A-
          </button>
          <button
            type='button'
            className='btn btn-xs btn-ghost border-base-content/20 border'
            aria-label={_('Increase font size')}
            onClick={() => applySetting({ defaultFontSize: Math.min(34, fontSize + 2) })}
          >
            A+
          </button>
          <button
            type='button'
            className='btn btn-xs btn-ghost border-base-content/20 border'
            onClick={cycleLineHeight}
            aria-label={_('Line height')}
          >
            {lineHeight.toFixed(1)}×
          </button>
          <button
            type='button'
            className='btn btn-xs btn-ghost border-base-content/20 border'
            onClick={cycleMargins}
            aria-label={_('Margins')}
          >
            {activeMarginLabel}
          </button>
          <button
            type='button'
            className='btn btn-xs btn-ghost'
            aria-label={_('Exit Reflow')}
            onClick={() => applySetting({ pdfReflowMode: false })}
          >
            <MdClose className='size-4' />
          </button>
        </div>
      </div>

      <div
        ref={scrollRef}
        className='min-h-0 flex-1 overflow-y-auto py-5'
        style={{
          paddingLeft: `${marginX}px`,
          paddingRight: `${marginX}px`,
          fontSize: `${fontSize}px`,
          lineHeight,
        }}
      >
        {loading ? (
          <p className='opacity-60'>{_('Preparing page text...')}</p>
        ) : pageData && pageData.blocks.length > 0 ? (
          <article className='mx-auto max-w-[68ch] space-y-4'>
            {pageData.blocks.map((block, idx) =>
              block.kind === 'heading' ? (
                <h2
                  key={`${currentPage}-h-${idx}`}
                  className='pt-2 text-[1.22em] font-semibold leading-snug'
                >
                  {block.text}
                </h2>
              ) : (
                <p key={`${currentPage}-p-${idx}`} className='text-pretty'>
                  {block.text}
                </p>
              ),
            )}
          </article>
        ) : (
          <div className='mx-auto flex max-w-md flex-col items-start gap-3 pt-10'>
            <p className='text-base font-medium'>
              {_('This page appears to be scanned or has no selectable text.')}
            </p>
            <button
              type='button'
              className='btn btn-sm btn-contrast'
              onClick={() => setLocalOcrDialogVisible(true)}
            >
              {_('Run Offline OCR')}
            </button>
          </div>
        )}
      </div>

      <div className='border-base-content/15 flex items-center justify-between border-t px-3 py-2 text-xs'>
        <button
          type='button'
          className='btn btn-sm btn-ghost gap-1'
          disabled={currentPage <= 0}
          onClick={() => goToPage(currentPage - 1)}
        >
          <MdChevronLeft className='size-4' />
          {_('Prev')}
        </button>
        <span className='opacity-70'>{_('Swipe left for next page')}</span>
        <button
          type='button'
          className='btn btn-sm btn-ghost gap-1'
          disabled={currentPage >= totalPages - 1}
          onClick={() => goToPage(currentPage + 1)}
        >
          {_('Next')}
          <MdChevronRight className='size-4' />
        </button>
      </div>
    </div>
  );
};

export default PdfReflowOverlay;
