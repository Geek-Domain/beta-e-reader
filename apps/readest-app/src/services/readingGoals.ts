import { getReadingBars, getStreaks, toDateKey } from '@/services/statistics/readingStats';

export interface ReadingGoalConfig {
  dailyMinutes: number;
  weeklyMinutes: number;
  reminderEnabled: boolean;
  reminderTimeHHMM: string;
  lastRemindedDateKey?: string;
}

export interface ReadingGoalProgress {
  dateKey: string;
  todayMinutes: number;
  weeklyMinutes: number;
  dailyTargetMinutes: number;
  weeklyTargetMinutes: number;
  dailyPercent: number;
  weeklyPercent: number;
  currentStreakDays: number;
  longestStreakDays: number;
  dailyMet: boolean;
  weeklyMet: boolean;
}

export interface ReminderDecision {
  shouldRemind: boolean;
  dateKey: string;
  blockedReason?:
    | 'disabled'
    | 'already-reminded-today'
    | 'goal-already-met'
    | 'before-scheduled-time'
    | 'permission-denied';
}

const STORAGE_KEY = 'beta-e-reader:reading-goals:v1';

export const DEFAULT_READING_GOAL_CONFIG: ReadingGoalConfig = {
  dailyMinutes: 20,
  weeklyMinutes: 120,
  reminderEnabled: false,
  reminderTimeHHMM: '20:00',
};

export function clampGoalConfig(partial: Partial<ReadingGoalConfig>): ReadingGoalConfig {
  const daily = Number(partial.dailyMinutes);
  const weekly = Number(partial.weeklyMinutes);
  const timeMatch = /^\d{2}:\d{2}$/.test(partial.reminderTimeHHMM ?? '')
    ? partial.reminderTimeHHMM!
    : DEFAULT_READING_GOAL_CONFIG.reminderTimeHHMM;
  return {
    dailyMinutes:
      Number.isFinite(daily) && daily > 0
        ? Math.min(720, Math.round(daily))
        : DEFAULT_READING_GOAL_CONFIG.dailyMinutes,
    weeklyMinutes:
      Number.isFinite(weekly) && weekly > 0
        ? Math.min(5040, Math.round(weekly))
        : DEFAULT_READING_GOAL_CONFIG.weeklyMinutes,
    reminderEnabled: Boolean(partial.reminderEnabled),
    reminderTimeHHMM: timeMatch,
    lastRemindedDateKey:
      typeof partial.lastRemindedDateKey === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(partial.lastRemindedDateKey)
        ? partial.lastRemindedDateKey
        : undefined,
  };
}

export function loadReadingGoalConfig(): ReadingGoalConfig {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_READING_GOAL_CONFIG };
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_READING_GOAL_CONFIG };
    return clampGoalConfig(JSON.parse(raw) as Partial<ReadingGoalConfig>);
  } catch {
    return { ...DEFAULT_READING_GOAL_CONFIG };
  }
}

export function saveReadingGoalConfig(config: ReadingGoalConfig): ReadingGoalConfig {
  const clean = clampGoalConfig(config);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(clean));
    } catch {
      // Storage may be restricted in private mode; caller still keeps state in memory.
    }
  }
  return clean;
}

/**
 * Deduplicate quarter-hour statistics buckets by `(quarter, sourceKey)` or
 * take max seconds per quarter when merging overlapping local/synced snapshots.
 */
export function mergeQuarterBuckets(
  buckets: Array<{ quarter: number; seconds: number }>,
): Array<{ quarter: number; seconds: number }> {
  const byQuarter = new Map<number, number>();
  for (const item of buckets) {
    if (!Number.isInteger(item.quarter) || !Number.isFinite(item.seconds) || item.seconds < 0) {
      continue;
    }
    const existing = byQuarter.get(item.quarter) ?? 0;
    // Quarter buckets cover 900s; cap per bucket and deduplicate identical quarter slots via max.
    byQuarter.set(item.quarter, Math.min(900, Math.max(existing, item.seconds)));
  }
  return [...byQuarter.entries()].map(([quarter, seconds]) => ({ quarter, seconds }));
}

export function computeGoalProgress(
  daily: Map<string, number>,
  config: ReadingGoalConfig,
  now = new Date(),
): ReadingGoalProgress {
  const dateKey = toDateKey(now);
  const todaySeconds = daily.get(dateKey) ?? 0;
  const weekBars = getReadingBars(daily, 'week', now);
  const weeklySeconds = weekBars.reduce((acc, bar) => acc + bar.seconds, 0);
  const streaks = getStreaks(daily, now);

  const todayMinutes = Math.round((todaySeconds / 60) * 10) / 10;
  const weeklyMinutes = Math.round((weeklySeconds / 60) * 10) / 10;
  const dailyPercent = Math.min(100, Math.round((todayMinutes / config.dailyMinutes) * 100));
  const weeklyPercent = Math.min(100, Math.round((weeklyMinutes / config.weeklyMinutes) * 100));

  return {
    dateKey,
    todayMinutes,
    weeklyMinutes,
    dailyTargetMinutes: config.dailyMinutes,
    weeklyTargetMinutes: config.weeklyMinutes,
    dailyPercent,
    weeklyPercent,
    currentStreakDays: streaks.current,
    longestStreakDays: streaks.longest,
    dailyMet: todayMinutes >= config.dailyMinutes,
    weeklyMet: weeklyMinutes >= config.weeklyMinutes,
  };
}

export function evaluateReminderState(
  now: Date,
  config: ReadingGoalConfig,
  dailyMet: boolean,
  notificationPermission: NotificationPermission | 'unsupported' = typeof Notification ===
  'undefined'
    ? 'unsupported'
    : Notification.permission,
): ReminderDecision {
  const dateKey = toDateKey(now);
  if (!config.reminderEnabled) {
    return { shouldRemind: false, dateKey, blockedReason: 'disabled' };
  }
  if (notificationPermission === 'denied' || notificationPermission === 'unsupported') {
    return { shouldRemind: false, dateKey, blockedReason: 'permission-denied' };
  }
  if (config.lastRemindedDateKey === dateKey) {
    return { shouldRemind: false, dateKey, blockedReason: 'already-reminded-today' };
  }
  if (dailyMet) {
    return { shouldRemind: false, dateKey, blockedReason: 'goal-already-met' };
  }
  const [hh, mm] = config.reminderTimeHHMM.split(':').map(Number);
  const scheduledMinutes = (hh || 20) * 60 + (mm || 0);
  const currentMinutes = now.getHours() * 60 + now.getMinutes();
  if (currentMinutes < scheduledMinutes) {
    return { shouldRemind: false, dateKey, blockedReason: 'before-scheduled-time' };
  }
  return { shouldRemind: true, dateKey };
}
