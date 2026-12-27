'use client';

import clsx from 'clsx';
import * as React from 'react';
import { useEffect, useMemo, Suspense } from 'react';
import { useRouter } from 'next/navigation';

import { useEnv } from '@/context/EnvContext';
import { useTheme } from '@/hooks/useTheme';
import { useLibrary } from '@/hooks/useLibrary';
import { useThemeStore } from '@/store/themeStore';
import { useReaderStore } from '@/store/readerStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useBookProgress } from '@/store/readerProgressStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useNotebookStore } from '@/store/notebookStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useDeviceControlStore } from '@/store/deviceStore';
import { useScreenWakeLock } from '@/hooks/useScreenWakeLock';
import { useScreenBrightness } from '@/app/reader/hooks/useScreenBrightness';
import { useTransferQueue } from '@/hooks/useTransferQueue';
import { useReplicaPull } from '@/hooks/useReplicaPull';
import { eventDispatcher } from '@/utils/event';
import { interceptWindowOpen } from '@/utils/open';
import { mountAdditionalFonts } from '@/styles/fonts';
import { isTauriAppPlatform } from '@/services/environment';
import { getSysFontsList, setSystemUIVisibility } from '@/utils/bridge';
import { AboutWindow } from '@/components/AboutWindow';
import ReadingStatsDialog from '@/components/stats/ReadingStatsDialog';
import { VocabularyDialog } from '@/components/vocabulary/VocabularyDialog';
import { KeyboardShortcutsHelp } from '@/components/KeyboardShortcutsHelp';
import { UpdaterWindow } from '@/components/UpdaterWindow';
import LocalOcrDialog from '@/components/ocr/LocalOcrPanel';
import {
  createNativePdfOcrEngine,
  getOcrPage,
  getPreferredOcrLang,
  isImageOnlyPage,
  runLocalOcr,
} from '@/services/ocr/localOcr';
import { BackgroundOcrQueue } from '@/services/ocr/ocrQueue';
import StudyToolsDialog from '@/components/study/StudyToolsPanel';
import { ProofreadRulesManager } from './ProofreadRules';
import { Toast } from '@/components/Toast';
import { getLocale } from '@/utils/misc';
import { initDayjs } from '@/utils/time';
import ReaderContent from './ReaderContent';

/*
Z-Index Layering Guide:
---------------------------------
99 – Window Border (Linux only)
     • Ensures the border stays on top of all UI elements.
50 – Loading Progress / Toast Notifications / Dialogs / Popups
     • Includes Settings, About, Updater, KOSync dialogs and Annotation popups.
45 – Sidebar / Notebook (Unpinned)
     • Floats above the content but below global dialogs.
40 – TTS Bar
     • Mini controls for TTS playback on top of the TTS Control.
30 – TTS Control
     • Persistent TTS icon/panel.
20 – Menu / Sidebar / Notebook (Pinned)
     • Docked navigation or note views.
10 – Headerbar / Footbar / Ribbon
     • Top toolbar, bottom footbar and ribbon elements.
 0 – Base Content
     • Main reading area or background content.
*/

const Reader: React.FC<{ ids?: string }> = ({ ids }) => {
  const router = useRouter();
  const { appService } = useEnv();
  const { settings } = useSettingsStore();
  const { libraryLoaded } = useLibrary();
  const { sideBarBookKey } = useSidebarStore();
  const { hoveredBookKey } = useReaderStore();
  const bookKeys = useReaderStore((s) => s.bookKeys);
  const getBookData = useBookDataStore((s) => s.getBookData);
  const activeBookKey = sideBarBookKey || bookKeys[0] || '';
  const activeBookData = activeBookKey ? getBookData(activeBookKey) : undefined;
  const activeProgress = useBookProgress(activeBookKey || null);
  const activeViewSettings = useReaderStore((s) =>
    activeBookKey ? s.viewStates[activeBookKey]?.viewSettings : undefined,
  );
  const fallbackBookHash = ids?.split(',')[0]?.split('-')[0] ?? 'local-book';
  const activeBookHash = activeBookData?.book?.hash || fallbackBookHash;
  const activePageIndex = Math.max(0, activeProgress?.section?.current ?? 0);
  const totalPdfPages =
    activeBookData?.book?.format === 'PDF' ? (activeBookData?.bookDoc?.sections?.length ?? 0) : 0;
  const nativeOcrEngine = useMemo(
    () =>
      createNativePdfOcrEngine({
        resolveFilePath: async () => {
          const book = activeBookData?.book;
          if (book && appService?.resolveNativeBookFilePath) {
            const resolved = await appService.resolveNativeBookFilePath(book).catch(() => null);
            if (resolved) return resolved;
          }
          const loc = (
            activeBookData?.file as (File & { getNativeLocation?: () => { path: string } }) | null
          )?.getNativeLocation?.().path;
          return loc || null;
        },
        osPlatform: appService?.osPlatform,
        langHint: activeBookData?.book?.primaryLanguage,
      }),
    [activeBookData?.book, activeBookData?.file, appService],
  );
  // Automatically queue offline OCR for scanned PDFs on Android without blocking reading.
  useEffect(() => {
    if (
      appService?.osPlatform !== 'android' ||
      activeBookData?.book?.format !== 'PDF' ||
      activeViewSettings?.autoBackgroundOcr === false ||
      totalPdfPages <= 0
    ) {
      return;
    }
    const bookDoc = activeBookData?.bookDoc;
    if (!bookDoc?.sections?.length) return;
    let cancelled = false;
    let queue: BackgroundOcrQueue | null = null;

    const isSectionScanned = async (idx: number): Promise<boolean> => {
      const sec = bookDoc.sections[idx];
      if (!sec?.createDocument) return false;
      try {
        const doc = await sec.createDocument();
        const text = doc.body?.textContent ?? '';
        return isImageOnlyPage(text);
      } catch {
        return false;
      }
    };

    void (async () => {
      const sampleCurr = await isSectionScanned(activePageIndex);
      const sampleNext =
        activePageIndex + 1 < totalPdfPages ? await isSectionScanned(activePageIndex + 1) : false;
      if (cancelled || (!sampleCurr && !sampleNext)) return;
      queue = new BackgroundOcrQueue({
        totalPages: totalPdfPages,
        initialPage: activePageIndex,
        yieldMs: 400,
        isPageCached: (p) => Boolean(getOcrPage(activeBookHash, p)),
        isPageScanned: isSectionScanned,
        runPageOcr: async (p, signal) => {
          await runLocalOcr({
            bookHash: activeBookHash,
            pageIndex: p,
            langHint: getPreferredOcrLang(),
            signal,
            engine: nativeOcrEngine,
          });
        },
      });
      void queue.start();
    })();

    return () => {
      cancelled = true;
      queue?.abort();
    };
  }, [
    activeBookData?.book?.format,
    activeBookData?.bookDoc,
    activeBookHash,
    activePageIndex,
    activeViewSettings?.autoBackgroundOcr,
    appService?.osPlatform,
    nativeOcrEngine,
    totalPdfPages,
  ]);

  const handleUseOcrForSpeech = (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(clean);
      if (activeBookData?.book?.primaryLanguage) {
        utterance.lang = activeBookData.book.primaryLanguage;
      }
      window.speechSynthesis.speak(utterance);
      eventDispatcher.dispatch('toast', {
        message: 'Reading recognised OCR text aloud.',
        type: 'info',
      });
    } else {
      eventDispatcher.dispatch('toast', {
        message: 'Speech playback is unavailable on this device.',
        type: 'warning',
      });
    }
  };
  const { showSystemUI, dismissSystemUI } = useThemeStore();
  const { acquireBackKeyInterception, releaseBackKeyInterception } = useDeviceControlStore();
  const { isSideBarVisible, isSideBarPinned } = useSidebarStore();
  const { getIsSideBarVisible, setSideBarVisible } = useSidebarStore();
  const { isNotebookVisible, isNotebookPinned } = useNotebookStore();
  const { getIsNotebookVisible, setNotebookVisible } = useNotebookStore();
  const { isDarkMode, systemUIAlwaysHidden, isRoundedWindow } = useThemeStore();

  const { onUpdateInsets } = useTheme({
    systemUIVisible: settings.alwaysShowStatusBar,
    appThemeColor: 'base-100',
    themeScope: 'reader',
  });
  useScreenWakeLock(settings.screenWakeLock, appService?.hasWindow, appService?.isIOSApp);
  useScreenBrightness();
  useTransferQueue(libraryLoaded, 5000);
  // Reader needs dictionaries for word-lookup, fonts for rendering, and
  // textures for the page background. Mounted here (not in the app-
  // router page wrapper) so the web pages-router entry at
  // `pages/reader/[ids].tsx` also gets the pull. Module-scoped dedup
  // means navigating between library and reader doesn't re-pull.
  useReplicaPull({ kinds: ['dictionary', 'font', 'texture'] });

  useEffect(() => {
    mountAdditionalFonts(document);
    interceptWindowOpen();
    if (isTauriAppPlatform()) {
      setTimeout(getSysFontsList, 3000);
    }
    initDayjs(getLocale());
  }, []);

  const handleKeyDown = (event: CustomEvent) => {
    if (event.detail.keyName === 'Back') {
      const { hoveredBookKey, setHoveredBookKey } = useReaderStore.getState();
      if (hoveredBookKey) {
        setHoveredBookKey('');
        (document.activeElement as HTMLElement)?.blur();
      } else if (getIsSideBarVisible() && !isSideBarPinned) {
        setSideBarVisible(false);
      } else if (getIsNotebookVisible() && !isNotebookPinned) {
        setNotebookVisible(false);
      } else {
        void eventDispatcher.dispatch('close-reader', { onClose: () => router.back() });
      }
      return true;
    }
    return false;
  };

  useEffect(() => {
    if (!appService?.isAndroidApp) return;
    acquireBackKeyInterception();
    return () => {
      releaseBackKeyInterception();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [appService?.isAndroidApp]);

  useEffect(() => {
    if (appService?.isAndroidApp) {
      eventDispatcher.onSync('native-key-down', handleKeyDown);
    }
    return () => {
      if (appService?.isAndroidApp) {
        eventDispatcher.offSync('native-key-down', handleKeyDown);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    appService?.isAndroidApp,
    sideBarBookKey,
    isSideBarPinned,
    isSideBarVisible,
    isNotebookPinned,
    isNotebookVisible,
  ]);

  useEffect(() => {
    if (!appService?.isMobileApp) return;
    const systemUIVisible = !!hoveredBookKey || settings.alwaysShowStatusBar;
    const visible = !!(systemUIVisible && !systemUIAlwaysHidden);
    setSystemUIVisibility({ visible, darkMode: isDarkMode }).then(() => {
      // iPhone Duo's status bar carries a side inset of its own (its strip):
      // re-read it so the toolbar chrome clears the strip. Other devices never
      // re-read here.
      if (useThemeStore.getState().isIPhoneDuo) onUpdateInsets();
    });
    if (visible) {
      showSystemUI();
    } else {
      dismissSystemUI();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hoveredBookKey]);

  return libraryLoaded && settings.globalReadSettings ? (
    <div
      className={clsx(
        'reader-page bg-base-100 text-base-content full-height select-none overflow-hidden',
        appService?.hasRoundedWindow && isRoundedWindow && 'window-border rounded-window',
      )}
    >
      <Suspense fallback={<div className='full-height'></div>}>
        <ReaderContent ids={ids} settings={settings} />
        <AboutWindow />
        <ReadingStatsDialog />
        <VocabularyDialog />
        <KeyboardShortcutsHelp />
        <UpdaterWindow />
        <LocalOcrDialog
          bookHash={activeBookHash}
          pageIndex={activePageIndex}
          totalPages={totalPdfPages}
          osPlatform={appService?.osPlatform}
          engine={nativeOcrEngine}
          autoBackgroundOcr={activeViewSettings?.autoBackgroundOcr !== false}
          onUseForSpeech={handleUseOcrForSpeech}
        />
        <StudyToolsDialog
          bookHash={ids?.split(',')[0]?.split('-')[0] ?? 'local-book'}
          sections={[]}
          vocabEntries={[]}
          currentSectionIndex={0}
        />
        <ProofreadRulesManager />
        <Toast />
      </Suspense>
    </div>
  ) : (
    <div className='full-height bg-base-100'></div>
  );
};

export default Reader;
