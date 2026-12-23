import React, { useEffect, useState } from 'react';
import Dialog from '@/components/Dialog';
import { useEnv } from '@/context/EnvContext';
import { useAuth } from '@/context/AuthContext';
import { useTranslation } from '@/hooks/useTranslation';
import { StatisticsDb } from '@/services/statistics/statisticsDb';
import { isSyncCategoryEnabled } from '@/services/sync/syncCategories';
import { getDailySeconds, getStreaks, toDateKey } from '@/services/statistics/readingStats';
import { BoxedList, SettingsRow } from '@/components/settings/primitives';
import {
  computeGoalProgress,
  evaluateReminderState,
  loadReadingGoalConfig,
  saveReadingGoalConfig,
  type ReadingGoalConfig,
} from '@/services/readingGoals';
import { formatDuration } from '@/utils/duration';
import { getLocale } from '@/utils/misc';
import ReadingTimeChart from './ReadingTimeChart';
import ReadingHeatmap from './ReadingHeatmap';

export const setReadingStatsDialogVisible = (visible: boolean) => {
  const dialog = document.getElementById('reading_stats_window');
  if (dialog) {
    const event = new CustomEvent('setDialogVisibility', {
      detail: { visible },
    });
    dialog.dispatchEvent(event);
  }
};

interface ReadingStats {
  daily: Map<string, number>;
  totals: { seconds: number; books: number; pages: number };
}

const ReadingStatsContent: React.FC = () => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { user } = useAuth();
  const [stats, setStats] = useState<ReadingStats | null>(null);
  const [failed, setFailed] = useState(false);
  const [goalConfig, setGoalConfig] = useState<ReadingGoalConfig>(() => loadReadingGoalConfig());

  const updateGoalConfig = (patch: Partial<ReadingGoalConfig>) => {
    setGoalConfig((prev) => saveReadingGoalConfig({ ...prev, ...patch }));
  };

  useEffect(() => {
    if (!appService) return;
    let cancelled = false;
    const load = async (db: StatisticsDb) => {
      const [quarters, totals] = await Promise.all([
        db.getQuarterHourDurations(),
        db.getReadingTotals(),
      ]);
      if (!cancelled) setStats({ daily: getDailySeconds(quarters), totals });
    };
    StatisticsDb.open(appService)
      .then(async (db) => {
        await load(db);
        // Only an open book pulls stats, so from the library this device may
        // not have the account's other devices yet: show what's here, then pull.
        if (user && isSyncCategoryEnabled('stats')) {
          // Loaded here so the menus that import this dialog don't pull the
          // sync client (and its API base URL) into their module graph.
          const [{ SyncClient }, { pullStats }] = await Promise.all([
            import('@/libs/sync'),
            import('@/services/statistics/statsSync'),
          ]);
          await pullStats(db, new SyncClient()).catch((err) =>
            console.warn('Failed to pull reading stats:', err),
          );
          await load(db);
        }
      })
      .catch((err) => {
        console.error('Failed to load reading stats:', err);
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [appService, user]);

  if (failed) {
    return (
      <p className='text-base-content/70 py-10 text-center'>
        {_('Failed to load reading statistics')}
      </p>
    );
  }
  if (!stats) return null;

  const { daily, totals } = stats;
  const streaks = getStreaks(daily);
  const goalProgress = computeGoalProgress(daily, goalConfig);
  const reminderState = evaluateReminderState(new Date(), goalConfig, goalProgress.dailyMet);
  const time = (seconds: number) => formatDuration(Math.floor(seconds / 60), _);
  const days = (count: number) => _('{{count}} days', { count });

  return (
    <div className='flex flex-col gap-6 pb-6'>
      <BoxedList title={_('Reading Goals')} innerClassName='space-y-3 p-4'>
        <div className='grid grid-cols-2 gap-3 text-xs'>
          <label className='flex flex-col gap-1'>
            <span>{_('Daily target (min)')}</span>
            <input
              type='number'
              min={5}
              max={720}
              className='input input-bordered input-sm min-h-11 w-full'
              value={goalConfig.dailyMinutes}
              onChange={(e) => updateGoalConfig({ dailyMinutes: Number(e.target.value) })}
            />
          </label>
          <label className='flex flex-col gap-1'>
            <span>{_('Weekly target (min)')}</span>
            <input
              type='number'
              min={15}
              max={5040}
              className='input input-bordered input-sm min-h-11 w-full'
              value={goalConfig.weeklyMinutes}
              onChange={(e) => updateGoalConfig({ weeklyMinutes: Number(e.target.value) })}
            />
          </label>
        </div>
        <div className='space-y-1 text-xs'>
          <div className='flex justify-between'>
            <span>{_('Daily goal progress')}</span>
            <span className='tabular-nums'>
              {`${goalProgress.todayMinutes} / ${goalProgress.dailyTargetMinutes} min (${goalProgress.dailyPercent}%)`}
            </span>
          </div>
          <progress
            className='progress progress-primary w-full'
            value={goalProgress.dailyPercent}
            max={100}
          />
          <div className='flex justify-between pt-1'>
            <span>{_('Weekly goal progress')}</span>
            <span className='tabular-nums'>
              {`${goalProgress.weeklyMinutes} / ${goalProgress.weeklyTargetMinutes} min (${goalProgress.weeklyPercent}%)`}
            </span>
          </div>
          <progress
            className='progress progress-primary w-full'
            value={goalProgress.weeklyPercent}
            max={100}
          />
        </div>
        <div className='flex flex-wrap items-center justify-between gap-2 pt-1 text-xs'>
          <label className='flex min-h-11 cursor-pointer items-center gap-2'>
            <input
              type='checkbox'
              className='toggle toggle-sm'
              checked={goalConfig.reminderEnabled}
              onChange={(e) => updateGoalConfig({ reminderEnabled: e.target.checked })}
            />
            <span>{_('Daily local reminder')}</span>
          </label>
          <input
            type='time'
            aria-label={_('Reminder time')}
            className='input input-bordered input-sm min-h-11'
            value={goalConfig.reminderTimeHHMM}
            disabled={!goalConfig.reminderEnabled}
            onChange={(e) => updateGoalConfig({ reminderTimeHHMM: e.target.value })}
          />
        </div>
        {goalConfig.reminderEnabled && reminderState.blockedReason === 'permission-denied' && (
          <p role='status' className='text-base-content/70 text-xs'>
            {_(
              'Notifications are disabled or unavailable on this device. Reminders stay paused without interrupting reading.',
            )}
          </p>
        )}
      </BoxedList>
      <BoxedList title={_('Reading Time')} innerClassName='pe-4 py-4'>
        <ReadingTimeChart daily={daily} />
      </BoxedList>
      <BoxedList title={_('Activity')} innerClassName='pe-4 py-4'>
        <ReadingHeatmap daily={daily} />
      </BoxedList>
      <BoxedList title={_('Overview')}>
        <SettingsRow label={_('Today')}>
          <span className='tabular-nums'>{time(daily.get(toDateKey(new Date())) ?? 0)}</span>
        </SettingsRow>
        <SettingsRow label={_('Current Streak')}>
          <span className='tabular-nums'>{days(streaks.current)}</span>
        </SettingsRow>
        <SettingsRow label={_('Longest Streak')}>
          <span className='tabular-nums'>{days(streaks.longest)}</span>
        </SettingsRow>
      </BoxedList>
      <BoxedList title={_('All Time')}>
        <SettingsRow label={_('Reading Time')}>
          <span className='tabular-nums'>{time(totals.seconds)}</span>
        </SettingsRow>
        <SettingsRow label={_('Books')}>
          <span className='tabular-nums'>{totals.books.toLocaleString(getLocale())}</span>
        </SettingsRow>
        <SettingsRow label={_('Pages')}>
          <span className='tabular-nums'>{totals.pages.toLocaleString(getLocale())}</span>
        </SettingsRow>
      </BoxedList>
    </div>
  );
};

export const ReadingStatsDialog: React.FC = () => {
  const _ = useTranslation();
  const [isOpen, setIsOpen] = useState(false);

  useEffect(() => {
    const handleCustomEvent = (event: CustomEvent) => {
      setIsOpen(event.detail.visible);
    };

    const el = document.getElementById('reading_stats_window');
    if (el) {
      el.addEventListener('setDialogVisibility', handleCustomEvent as EventListener);
    }

    return () => {
      if (el) {
        el.removeEventListener('setDialogVisibility', handleCustomEvent as EventListener);
      }
    };
  }, []);

  return (
    <Dialog
      id='reading_stats_window'
      isOpen={isOpen}
      title={_('Reading Statistics')}
      onClose={() => setIsOpen(false)}
      useOverlayScroll
      boxClassName='sm:h-[85%]! sm:w-[560px]! sm:max-w-(--breakpoint-sm)!'
      contentClassName='px-4! sm:px-6!'
    >
      {isOpen && <ReadingStatsContent />}
    </Dialog>
  );
};

export default ReadingStatsDialog;
