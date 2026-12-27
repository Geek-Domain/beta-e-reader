export type BackgroundOcrQueueState = 'idle' | 'running' | 'paused' | 'done' | 'error';

export interface BackgroundOcrProgress {
  state: BackgroundOcrQueueState;
  completed: number;
  total: number;
  skippedTextPages: number;
  currentPage: number | null;
  error?: string;
}

export interface BackgroundOcrQueueOptions {
  totalPages: number;
  initialPage?: number;
  yieldMs?: number;
  isPageCached: (pageIndex: number) => boolean;
  isPageScanned: (pageIndex: number) => Promise<boolean>;
  runPageOcr: (pageIndex: number, signal: AbortSignal) => Promise<void>;
  onProgress?: (progress: BackgroundOcrProgress) => void;
}

export function buildOcrPriorityOrder(totalPages: number, initialPage = 0): number[] {
  if (totalPages <= 0) return [];
  const start = Math.max(0, Math.min(initialPage, totalPages - 1));
  const seen = new Set<number>();
  const order: number[] = [];
  const push = (idx: number) => {
    if (idx < 0 || idx >= totalPages || seen.has(idx)) return;
    seen.add(idx);
    order.push(idx);
  };

  // Current page + immediate lookahead first, then previous page, then rest ascending.
  push(start);
  push(start + 1);
  push(start + 2);
  push(start - 1);
  for (let i = 0; i < totalPages; i += 1) {
    push(i);
  }
  return order;
}

const delayWithAbort = (ms: number, signal: AbortSignal): Promise<void> => {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
};

export class BackgroundOcrQueue {
  private readonly opts: BackgroundOcrQueueOptions;
  private queue: number[];
  private state: BackgroundOcrQueueState = 'idle';
  private completed = 0;
  private skippedTextPages = 0;
  private currentPage: number | null = null;
  private lastError: string | undefined;
  private abortController: AbortController | null = null;
  private loopPromise: Promise<void> | null = null;
  private pauseWaiters: Array<() => void> = [];

  constructor(opts: BackgroundOcrQueueOptions) {
    this.opts = opts;
    this.queue = buildOcrPriorityOrder(opts.totalPages, opts.initialPage ?? 0);
  }

  getProgress(): BackgroundOcrProgress {
    return {
      state: this.state,
      completed: this.completed,
      total: this.opts.totalPages,
      skippedTextPages: this.skippedTextPages,
      currentPage: this.currentPage,
      ...(this.lastError ? { error: this.lastError } : {}),
    };
  }

  private emit(): void {
    this.opts.onProgress?.(this.getProgress());
  }

  prioritize(pageIndex: number): void {
    if (pageIndex < 0 || pageIndex >= this.opts.totalPages) return;
    const idx = this.queue.indexOf(pageIndex);
    if (idx > 0) {
      this.queue.splice(idx, 1);
      this.queue.unshift(pageIndex);
    } else if (idx === -1 && !this.opts.isPageCached(pageIndex)) {
      this.queue.unshift(pageIndex);
    }
  }

  start(): Promise<void> {
    if (this.loopPromise) {
      if (this.state === 'paused') this.resume();
      return this.loopPromise;
    }
    this.abortController = new AbortController();
    this.state = 'running';
    this.lastError = undefined;
    this.emit();
    this.loopPromise = this.runLoop(this.abortController.signal);
    return this.loopPromise;
  }

  pause(): void {
    if (this.state !== 'running') return;
    this.state = 'paused';
    this.emit();
  }

  resume(): void {
    if (this.state !== 'paused') return;
    this.state = 'running';
    this.emit();
    const waiters = this.pauseWaiters.splice(0, this.pauseWaiters.length);
    waiters.forEach((fn) => fn());
  }

  abort(): void {
    this.abortController?.abort();
    const waiters = this.pauseWaiters.splice(0, this.pauseWaiters.length);
    waiters.forEach((fn) => fn());
    this.currentPage = null;
    if (this.state !== 'done') {
      this.state = 'idle';
      this.emit();
    }
  }

  private async waitIfPaused(signal: AbortSignal): Promise<void> {
    while (this.state === 'paused' && !signal.aborted) {
      await new Promise<void>((resolve) => {
        const onDone = () => {
          signal.removeEventListener('abort', onDone);
          resolve();
        };
        signal.addEventListener('abort', onDone, { once: true });
        this.pauseWaiters.push(onDone);
      });
    }
  }

  private async runLoop(signal: AbortSignal): Promise<void> {
    const yieldMs = this.opts.yieldMs ?? 250;
    try {
      while (this.queue.length > 0 && !signal.aborted) {
        await this.waitIfPaused(signal);
        if (signal.aborted) break;

        const pageIndex = this.queue.shift()!;
        if (this.opts.isPageCached(pageIndex)) {
          this.completed += 1;
          this.emit();
          continue;
        }

        const scanned = await this.opts.isPageScanned(pageIndex);
        if (signal.aborted) break;
        if (!scanned) {
          this.skippedTextPages += 1;
          this.completed += 1;
          this.emit();
          continue;
        }

        this.currentPage = pageIndex;
        this.emit();
        await this.opts.runPageOcr(pageIndex, signal);
        if (signal.aborted) break;

        this.completed += 1;
        this.currentPage = null;
        this.emit();
        if (this.queue.length > 0) {
          await delayWithAbort(yieldMs, signal);
        }
      }
      if (!signal.aborted) {
        this.currentPage = null;
        this.state = 'done';
        this.emit();
      }
    } catch (err) {
      if (!signal.aborted) {
        this.currentPage = null;
        this.lastError = err instanceof Error ? err.message : String(err);
        this.state = 'error';
        this.emit();
      }
    } finally {
      this.loopPromise = null;
    }
  }
}

export const createBackgroundOcrQueue = (opts: BackgroundOcrQueueOptions) =>
  new BackgroundOcrQueue(opts);
