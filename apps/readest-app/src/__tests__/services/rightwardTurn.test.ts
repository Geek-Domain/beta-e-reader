import { afterEach, expect, it, vi } from 'vitest';
import {
  resolveReverseSwipeDirection,
  rightwardTurn,
  turnPage,
} from '@/app/reader/utils/rightwardTurn';
import { clearDiagnostics, getTimingSummary } from '@/services/diagnostics';
import type { FoliateView } from '@/types/view';

afterEach(() => {
  clearDiagnostics();
});

it('advances on a right-to-left swipe by default and reverses on a left-to-right swipe, ignoring taps and vertical movement', () => {
  // Progressive LTR default (reverseSwipe = false): right-to-left (dx < 0) advances.
  expect(rightwardTurn(-86, 7, 320)).toBe('next');
  expect(rightwardTurn(90, 3, 750)).toBe('prev');
  expect(rightwardTurn(-42, 0, 100)).toBe('next');
  expect(rightwardTurn(20, 1, 50)).toBeNull();
  expect(rightwardTurn(75, 100, 100)).toBeNull();
  expect(rightwardTurn(40, 1, 900)).toBeNull();
  // Native RTL flips horizontal swipe semantics while keeping vertical/velocity guards.
  expect(rightwardTurn(90, 3, 750, true)).toBe('next');
  expect(rightwardTurn(-86, 7, 320, true)).toBe('prev');
  // Explicit reverseSwipe=true inverts horizontal swipe direction.
  expect(rightwardTurn(90, 3, 750, false, true)).toBe('next');
  expect(rightwardTurn(-86, 7, 320, false, true)).toBe('prev');
  expect(rightwardTurn(90, 3, 750, true, true)).toBe('prev');
  expect(rightwardTurn(-86, 7, 320, true, true)).toBe('next');
  expect(resolveReverseSwipeDirection(undefined)).toBe(false);
  expect(resolveReverseSwipeDirection({})).toBe(false);
  expect(resolveReverseSwipeDirection({ reverseSwipeDirection: false })).toBe(false);
  expect(resolveReverseSwipeDirection({ swipeRightToAdvance: true } as never)).toBe(false);
  expect(resolveReverseSwipeDirection({ reverseSwipeDirection: true })).toBe(true);
});
it('prevents overlapping turns, respects reduced motion, and records page_turn timings', async () => {
  const renderer = document.createElement('div');
  renderer.setAttribute('animated', '');
  const animate = vi.fn();
  const view = Object.assign(document.createElement('div'), {
    renderer,
    animate,
    next: vi.fn().mockResolvedValue(undefined),
    prev: vi.fn().mockRejectedValueOnce(new Error('offline')),
  }) as unknown as FoliateView;
  await Promise.all([turnPage(view, 'next', true), turnPage(view, 'next', true)]);
  expect(view.next).toHaveBeenCalledTimes(1);
  await expect(turnPage(view, 'prev', true)).rejects.toThrow('offline');
  expect(renderer.hasAttribute('animated')).toBe(true);
  expect(renderer.hasAttribute('data-native-paper-commit')).toBe(false);
  await turnPage(view, 'next', false);
  expect(view.next).toHaveBeenCalledTimes(2);
  expect(animate).not.toHaveBeenCalled();
  const [summary] = getTimingSummary('page_turn');
  expect(summary?.count).toBe(3);
});
