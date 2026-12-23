import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_READING_GOAL_CONFIG,
  clampGoalConfig,
  computeGoalProgress,
  evaluateReminderState,
  loadReadingGoalConfig,
  mergeQuarterBuckets,
  saveReadingGoalConfig,
} from '@/services/readingGoals';
import { getDailySeconds, toDateKey } from '@/services/statistics/readingStats';

describe('readingGoals service', () => {
  afterEach(() => {
    try {
      localStorage.clear();
    } catch {}
  });

  it('deduplicates overlapping quarter-hour stats buckets without inflating time', () => {
    const q1 = Math.floor(new Date('2026-12-23T10:00:00').getTime() / 900_000);
    const q2 = q1 + 1;
    const deduped = mergeQuarterBuckets([
      { quarter: q1, seconds: 600 },
      { quarter: q1, seconds: 600 }, // duplicate sync snapshot
      { quarter: q1, seconds: 720 }, // updated same quarter
      { quarter: q2, seconds: 1200 }, // clamped to 900s
    ]);
    const daily = getDailySeconds(deduped);
    const key = toDateKey(new Date('2026-12-23T10:00:00'));
    expect(daily.get(key)).toBe(720 + 900);
  });

  it('tracks midnight rollover and timezone-local calendar day boundaries accurately', () => {
    const beforeMidnight = new Date(2026, 11, 23, 23, 55, 0);
    const afterMidnight = new Date(2026, 11, 24, 0, 5, 0);
    const day1Key = toDateKey(beforeMidnight);
    const day2Key = toDateKey(afterMidnight);
    expect(day1Key).not.toBe(day2Key);

    const daily = new Map<string, number>([[day1Key, 1500]]); // 25m on Dec 23
    const cfg = clampGoalConfig({ dailyMinutes: 20, weeklyMinutes: 100 });

    const beforeProgress = computeGoalProgress(daily, cfg, beforeMidnight);
    expect(beforeProgress.todayMinutes).toBe(25);
    expect(beforeProgress.dailyMet).toBe(true);
    expect(beforeProgress.currentStreakDays).toBe(1);

    const afterProgress = computeGoalProgress(daily, cfg, afterMidnight);
    expect(afterProgress.todayMinutes).toBe(0);
    expect(afterProgress.dailyMet).toBe(false);
    expect(afterProgress.weeklyMinutes).toBe(25);
    expect(afterProgress.currentStreakDays).toBe(1); // streak preserved through yesterday
  });

  it('prevents duplicate reminders on the same day and degrades cleanly on notification denial', () => {
    const baseCfg = saveReadingGoalConfig({
      ...DEFAULT_READING_GOAL_CONFIG,
      reminderEnabled: true,
      reminderTimeHHMM: '19:00',
    });
    expect(loadReadingGoalConfig().reminderEnabled).toBe(true);

    const evening = new Date(2026, 11, 23, 20, 15, 0);
    const dateKey = toDateKey(evening);

    // Denied permission never schedules/fires
    expect(evaluateReminderState(evening, baseCfg, false, 'denied')).toEqual({
      shouldRemind: false,
      dateKey,
      blockedReason: 'permission-denied',
    });

    // Granted permission fires once at/after scheduled time if daily goal unmet
    expect(evaluateReminderState(evening, baseCfg, false, 'granted')).toEqual({
      shouldRemind: true,
      dateKey,
    });

    // Second check on same day is deduplicated once recorded
    const remindedCfg = saveReadingGoalConfig({ ...baseCfg, lastRemindedDateKey: dateKey });
    expect(evaluateReminderState(evening, remindedCfg, false, 'granted')).toEqual({
      shouldRemind: false,
      dateKey,
      blockedReason: 'already-reminded-today',
    });

    // Next day resets eligibility automatically
    const nextEvening = new Date(2026, 11, 24, 20, 15, 0);
    expect(evaluateReminderState(nextEvening, remindedCfg, false, 'granted').shouldRemind).toBe(
      true,
    );
  });
});
