import { recordTiming } from '@/services/diagnostics';
import type { FoliateView } from '@/types/view';

export function resolveReverseSwipeDirection(
  viewSettings: { reverseSwipeDirection?: boolean } | null | undefined,
): boolean {
  return viewSettings?.reverseSwipeDirection === true;
}

// The book's writing direction stays intact. By default (reverseSwipe = false),
// progressive swipe applies: right-to-left (dx < 0) advances in LTR books and
// left-to-right (dx > 0) advances in native RTL books. Setting reverseSwipe = true
// inverts horizontal swipe direction.
export function rightwardTurn(
  dx: number,
  dy: number,
  elapsed: number,
  rtl = false,
  reverseSwipe = false,
): 'next' | 'prev' | null {
  const distance = Math.abs(dx);
  if (distance < 32 || distance < Math.abs(dy) * 1.35) return null;
  if (distance < 72 && distance / Math.max(1, elapsed) < 0.22) return null;
  const forwardRight = Boolean(reverseSwipe) !== Boolean(rtl);
  const forward = forwardRight ? dx > 0 : dx < 0;
  return forward ? 'next' : 'prev';
}

const active = new WeakSet<FoliateView>();
export async function turnPage(view: FoliateView, direction: 'next' | 'prev', animated: boolean) {
  if (active.has(view)) return;
  active.add(view);
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const renderer = view.renderer;
  const wasAnimated = renderer.hasAttribute('animated');
  const commit = renderer.hasAttribute('data-native-paper-commit');
  try {
    // Avoid moving the full chapter strip on every touchmove, or running
    // two animations in opposite directions. Navigate once on release.
    if (wasAnimated) renderer.removeAttribute('animated');
    renderer.setAttribute('data-native-paper-commit', '');
    await view[direction]();
    if (
      animated &&
      wasAnimated &&
      !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches &&
      view.isConnected
    ) {
      view.animate?.(
        [
          { transform: 'translateX(' + (direction === 'next' ? -18 : 18) + 'px)', opacity: 0.83 },
          { transform: 'translateX(0)', opacity: 1 },
        ],
        { duration: 155, easing: 'cubic-bezier(.22,.7,.26,1)' },
      );
    }
  } finally {
    const finishedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
    recordTiming('page_turn', finishedAt - startedAt, {
      direction,
      animated: Boolean(animated),
    });
    if (wasAnimated) renderer.setAttribute('animated', '');
    if (!commit) renderer.removeAttribute('data-native-paper-commit');
    active.delete(view);
  }
}
