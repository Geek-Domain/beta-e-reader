import { describe, expect, it, vi } from 'vitest';
import { BackgroundOcrQueue, buildOcrPriorityOrder } from '@/services/ocr/ocrQueue';

describe('BackgroundOcrQueue', () => {
  it('orders current page, lookahead, previous, and remaining pages ascending', () => {
    expect(buildOcrPriorityOrder(6, 3)).toEqual([3, 4, 5, 2, 0, 1]);
    expect(buildOcrPriorityOrder(3, 0)).toEqual([0, 1, 2]);
    expect(buildOcrPriorityOrder(0, 0)).toEqual([]);
  });

  it('skips cached and text pages while running concurrency-1 OCR', async () => {
    const processed: number[] = [];
    const queue = new BackgroundOcrQueue({
      totalPages: 4,
      initialPage: 1,
      yieldMs: 0,
      isPageCached: (p) => p === 2,
      isPageScanned: async (p) => p !== 0,
      runPageOcr: async (p) => {
        processed.push(p);
      },
    });

    await queue.start();
    const progress = queue.getProgress();
    expect(processed).toEqual([1, 3]);
    expect(progress.state).toBe('done');
    expect(progress.completed).toBe(4);
    expect(progress.skippedTextPages).toBe(1);
  });

  it('supports prioritize, pause, resume, and abort cleanly', async () => {
    const processed: number[] = [];
    let releaseFirst: (() => void) | null = null;
    const queue = new BackgroundOcrQueue({
      totalPages: 5,
      initialPage: 0,
      yieldMs: 0,
      isPageCached: () => false,
      isPageScanned: async () => true,
      runPageOcr: async (p) => {
        processed.push(p);
        if (p === 0) {
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        }
      },
    });

    const runPromise = queue.start();
    await vi.waitFor(() => expect(processed).toEqual([0]));
    queue.pause();
    queue.prioritize(4);
    releaseFirst!();
    await Promise.resolve();
    expect(queue.getProgress().state).toBe('paused');
    queue.resume();
    await runPromise;
    expect(processed[1]).toBe(4);
    expect(queue.getProgress().state).toBe('done');

    const abortProcessed: number[] = [];
    const abortQueue = new BackgroundOcrQueue({
      totalPages: 4,
      initialPage: 0,
      yieldMs: 20,
      isPageCached: () => false,
      isPageScanned: async () => true,
      runPageOcr: async (p) => {
        abortProcessed.push(p);
        if (p === 0) abortQueue.abort();
      },
    });
    await abortQueue.start();
    expect(abortProcessed).toEqual([0]);
    expect(abortQueue.getProgress().state).toBe('idle');
  });
});
