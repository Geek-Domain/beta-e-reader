import React, { useEffect, useState } from 'react';
import clsx from 'clsx';
import { MdCheck } from 'react-icons/md';
import { applyPageTurnAttributes } from '@/app/reader/hooks/useCapturedTurn';
import { resolveReverseSwipeDirection } from '@/app/reader/utils/rightwardTurn';
import { useEnv } from '@/context/EnvContext';
import { saveViewSettings } from '@/helpers/settings';
import { useTranslation } from '@/hooks/useTranslation';
import { isBuildingHub } from '@/services/buildingHub';
import { useBookDataStore } from '@/store/bookDataStore';
import { useReaderStore } from '@/store/readerStore';
import { useSettingsStore } from '@/store/settingsStore';
import type { PageTurnStyle } from '@/types/book';
import SubPageHeader from './SubPageHeader';
import { BoxedList, SettingsSwitchRow } from './primitives';

interface PageTurnAnimationPanelProps {
  bookKey: string;
  onBack: () => void;
  onSync?: (next: {
    animated: boolean;
    pageTurnStyle: PageTurnStyle;
    reverseSwipeDirection: boolean;
  }) => void;
}

type AnimationOptionId = 'slide' | 'curl' | 'push' | 'none';

const PageTurnAnimationPanel: React.FC<PageTurnAnimationPanelProps> = ({
  bookKey,
  onBack,
  onSync,
}) => {
  const _ = useTranslation();
  const { envConfig, appService } = useEnv();
  const { getView, getViewSettings } = useReaderStore();
  const { getBookData } = useBookDataStore();
  const { settings } = useSettingsStore();
  const bookData = getBookData(bookKey);
  const viewSettings = getViewSettings(bookKey) || settings.globalViewSettings;
  const isAndroidBuildingHub = isBuildingHub() && Boolean(appService?.isAndroidApp);

  const [animated, setAnimated] = useState(viewSettings.animated);
  const [pageTurnStyle, setPageTurnStyle] = useState<PageTurnStyle>(
    viewSettings.pageTurnStyle || (isAndroidBuildingHub ? 'slide' : 'push'),
  );
  const [reverseSwipeDirection, setReverseSwipeDirection] = useState<boolean>(
    resolveReverseSwipeDirection(viewSettings),
  );
  const [prefersReducedMotion, setPrefersReducedMotion] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    setPrefersReducedMotion(media.matches);
    const listener = (event: MediaQueryListEvent) => setPrefersReducedMotion(event.matches);
    media.addEventListener?.('change', listener);
    return () => media.removeEventListener?.('change', listener);
  }, []);

  const isEink = Boolean(viewSettings.isEink);
  const selectedOption: AnimationOptionId =
    !animated || isEink
      ? 'none'
      : pageTurnStyle === 'curl' || pageTurnStyle === 'flip'
        ? 'curl'
        : pageTurnStyle === 'push'
          ? 'push'
          : 'slide';

  const applyImmediate = (
    nextAnimated: boolean,
    nextStyle: PageTurnStyle,
    nextReverseSwipe: boolean,
  ) => {
    const view = getView(bookKey);
    const fresh = getViewSettings(bookKey);
    if (view && fresh) {
      const merged = {
        ...fresh,
        animated: nextAnimated,
        pageTurnStyle: nextStyle,
        reverseSwipeDirection: nextReverseSwipe,
      };
      if (nextAnimated && !merged.isEink) {
        view.renderer.setAttribute('animated', '');
      } else {
        view.renderer.removeAttribute('animated');
      }
      applyPageTurnAttributes(view, merged, Boolean(bookData?.isFixedLayout));
    }
    onSync?.({
      animated: nextAnimated,
      pageTurnStyle: nextStyle,
      reverseSwipeDirection: nextReverseSwipe,
    });
  };

  const handleChoose = async (id: AnimationOptionId) => {
    const nextAnimated = id !== 'none';
    const nextStyle: PageTurnStyle = id === 'none' ? pageTurnStyle : id;
    setAnimated(nextAnimated);
    setPageTurnStyle(nextStyle);
    await saveViewSettings(envConfig, bookKey, 'animated', nextAnimated, false, false);
    if (id !== 'none') {
      await saveViewSettings(envConfig, bookKey, 'pageTurnStyle', nextStyle, false, false);
    }
    applyImmediate(nextAnimated, nextStyle, reverseSwipeDirection);
  };

  const handleToggleReverseSwipe = async () => {
    const next = !reverseSwipeDirection;
    setReverseSwipeDirection(next);
    await saveViewSettings(envConfig, bookKey, 'reverseSwipeDirection', next, false, false);
    applyImmediate(animated, pageTurnStyle, next);
  };

  const isBookRtl = Boolean(viewSettings.rtl);
  const forwardRight = isBookRtl !== reverseSwipeDirection;

  const handleResetBookDirectionLtr = async () => {
    await saveViewSettings(envConfig, bookKey, 'writingMode', 'horizontal-tb', true, false);
    const view = getView(bookKey);
    const fresh = getViewSettings(bookKey);
    if (fresh) {
      fresh.rtl = false;
      if (view) {
        applyPageTurnAttributes(view, { ...fresh, rtl: false }, Boolean(bookData?.isFixedLayout));
      }
    }
    onSync?.({ animated, pageTurnStyle, reverseSwipeDirection });
  };

  const options: Array<{ id: AnimationOptionId; title: string; description: string }> = [
    {
      id: 'slide',
      title: _('Slide'),
      description: _('Smooth finger-tracked slide over the next page.'),
    },
    {
      id: 'curl',
      title: _('Paper Curl'),
      description: _('Interactive page curl that follows your thumb.'),
    },
    {
      id: 'push',
      title: _('Push'),
      description: _('Side-by-side push that moves both pages together.'),
    },
    {
      id: 'none',
      title: _('None (Instant)'),
      description: _('Immediate page change with no motion.'),
    },
  ];

  return (
    <div className='my-4 w-full space-y-5'>
      <SubPageHeader
        parentLabel={_('Behavior')}
        currentLabel={_('Page Turn Animation')}
        description={_('Choose how pages move when you turn or swipe.')}
        onBack={onBack}
      />

      {(isEink || prefersReducedMotion) && (
        <div
          role='status'
          className='bg-base-200/70 text-base-content/80 rounded-xl px-4 py-3 text-sm sm:text-xs'
        >
          {isEink
            ? _('E-Ink mode is enabled, so page turns stay instant to avoid ghosting.')
            : _('Reduced motion is enabled on this device, so animations are simplified.')}
        </div>
      )}

      <BoxedList title={_('Animation Style')}>
        <div className='grid grid-cols-1 gap-2 p-2 sm:grid-cols-2'>
          {options.map((option) => {
            const active = selectedOption === option.id;
            const disabled = isEink && option.id !== 'none';
            return (
              <button
                key={option.id}
                type='button'
                disabled={disabled}
                aria-pressed={active}
                onClick={() => void handleChoose(option.id)}
                className={clsx(
                  'min-h-14 flex items-start justify-between gap-2 rounded-xl border px-3.5 py-3 text-left transition-colors',
                  active
                    ? 'border-primary bg-primary/10 text-base-content'
                    : 'border-base-300 bg-base-100 hover:bg-base-200/60 text-base-content',
                  disabled && 'cursor-not-allowed opacity-50',
                )}
              >
                <div className='min-w-0 flex-1'>
                  <div className='text-sm font-semibold'>{option.title}</div>
                  <div className='text-base-content/70 mt-0.5 text-xs'>{option.description}</div>
                </div>
                {active && (
                  <MdCheck size={18} className='text-primary mt-0.5 shrink-0' aria-hidden='true' />
                )}
              </button>
            );
          })}
        </div>
      </BoxedList>

      <BoxedList title={_('Swipe Direction')}>
        <SettingsSwitchRow
          label={_('Reverse Swipe Direction')}
          checked={reverseSwipeDirection}
          onChange={() => void handleToggleReverseSwipe()}
          data-setting-id='settings.control.reverseSwipeDirection'
        />
        <p className='text-base-content/60 px-4 pb-2 pt-1 text-xs'>
          {reverseSwipeDirection
            ? _(
                'Reversed swipe: swipe left-to-right for next page, right-to-left for previous page (flips automatically in RTL).',
              )
            : _(
                'Progressive swipe (default): swipe right-to-left for next page, left-to-right for previous page.',
              )}
        </p>
        <p className='text-base-content/70 px-4 pb-3 text-xs'>
          {_(
            `Active book direction: ${isBookRtl ? 'RTL' : 'LTR'} · ${
              forwardRight ? 'Left-to-right = Next page' : 'Right-to-left = Next page'
            }`,
          )}
        </p>
        {isBookRtl && (
          <div className='px-4 pb-3'>
            <button
              type='button'
              className='btn btn-outline btn-xs'
              onClick={() => void handleResetBookDirectionLtr()}
            >
              {_('Reset Book Direction to LTR')}
            </button>
          </div>
        )}
      </BoxedList>
    </div>
  );
};

export default PageTurnAnimationPanel;
