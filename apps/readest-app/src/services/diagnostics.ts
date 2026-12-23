const MAX_TIMING_SAMPLES = 60;
const MAX_DIAG_EVENTS = 120;
const MAX_MESSAGE_CHARS = 140;

export type DiagLevel = 'info' | 'warn' | 'error';

export interface DiagEvent {
  timestamp: string;
  level: DiagLevel;
  source: string;
  message: string;
  meta?: Record<string, string | number | boolean>;
}

export interface TimingSummary {
  metric: string;
  count: number;
  lastMs: number;
  medianMs: number;
  avgMs: number;
  p95Ms: number;
  maxMs: number;
}

const SENSITIVE_KEY_PATTERN =
  /^(title|bookTitle|author|text|ssml|passage|content|prompt|quote|note|ocrText|pin|password|passphrase|secret|token|key|apiKey|filename|filePath|path|bookName|bookId|email|user|deviceId|fingerprint)$/i;

/**
 * Strip PII, local filesystem paths, credentials, emails, and long text
 * fragments before storing or exporting diagnostic strings.
 */
export function sanitizeDiagText(input: string): string {
  if (!input) return '';
  let scrubbed = input
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[redacted-email]')
    .replace(/Bearer\s+[A-Za-z0-9._~+/-]+=*/gi, 'Bearer [redacted-secret]')
    .replace(/\b(?:sk|pk|gh[pousr]|AIza)[-_A-Za-z0-9]{8,}\b/g, '[redacted-secret]')
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '[redacted-id]')
    .replace(/\b[0-9a-f]{24,64}\b/gi, '[redacted-id]')
    .replace(/\b(?:token|key|secret|password|auth)=([^&\s]+)/gi, '$1=[redacted]')
    .replace(/\b(?:file|content):\/\/[^\s"']+/gi, '[redacted-path]')
    .replace(/[A-Za-z]:\\[^\s"']+/g, '[redacted-path]')
    .replace(/\/(?:Users|home|storage|data|sdcard|var|tmp|mnt|etc)\/[^\s"']+/g, '[redacted-path]')
    .replace(/https?:\/\/([^/\s?#]+)[^\s]*/gi, 'https://$1/[redacted]')
    .replace(/\s+/g, ' ')
    .trim();

  if (scrubbed.length > MAX_MESSAGE_CHARS) {
    scrubbed = `${scrubbed.slice(0, MAX_MESSAGE_CHARS - 3)}...`;
  }
  return scrubbed;
}

export function sanitizeDiagMeta(
  meta?: Record<string, unknown>,
): Record<string, string | number | boolean> | undefined {
  if (!meta) return undefined;
  const clean: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_KEY_PATTERN.test(key) || /secret|token|password|title|path|text/i.test(key)) {
      continue;
    }
    if (typeof value === 'number' && Number.isFinite(value)) {
      clean[key] = Math.round(value * 100) / 100;
    } else if (typeof value === 'boolean') {
      clean[key] = value;
    } else if (typeof value === 'string') {
      const safe = sanitizeDiagText(value);
      if (safe) clean[key] = safe;
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

const timingBuckets = new Map<string, number[]>();
const eventBuffer: DiagEvent[] = [];
let handlersInstalled = false;

export function recordTiming(
  metric: string,
  durationMs: number,
  meta?: Record<string, unknown>,
): void {
  if (!metric || typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0) {
    return;
  }
  const rounded = Math.round(Math.min(durationMs, 3_600_000) * 10) / 10;
  const bucket = timingBuckets.get(metric) ?? [];
  bucket.push(rounded);
  if (bucket.length > MAX_TIMING_SAMPLES) {
    bucket.shift();
  }
  timingBuckets.set(metric, bucket);

  if (meta) {
    recordDiagEvent('info', `perf:${metric}`, `${rounded}ms`, meta);
  }
}

export function startTimer(metric: string, baseMeta?: Record<string, unknown>) {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return (extraMeta?: Record<string, unknown>): number => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const elapsed = Math.max(0, now - startedAt);
    recordTiming(
      metric,
      elapsed,
      extraMeta || baseMeta ? { ...baseMeta, ...extraMeta } : undefined,
    );
    return elapsed;
  };
}

export function recordDiagEvent(
  level: DiagLevel,
  source: string,
  message: string,
  meta?: Record<string, unknown>,
): void {
  const safeSource = sanitizeDiagText(source) || 'app';
  const safeMessage = sanitizeDiagText(message) || level;
  const entry: DiagEvent = {
    timestamp: new Date().toISOString(),
    level,
    source: safeSource,
    message: safeMessage,
    meta: sanitizeDiagMeta(meta),
  };
  eventBuffer.push(entry);
  if (eventBuffer.length > MAX_DIAG_EVENTS) {
    eventBuffer.shift();
  }
}

export function recordDiagError(
  source: string,
  error: unknown,
  meta?: Record<string, unknown>,
): void {
  const msg =
    error instanceof Error
      ? `${error.name}: ${error.message}`
      : typeof error === 'string'
        ? error
        : 'Unexpected error';
  recordDiagEvent('error', source, msg, meta);
}

export function getTimingSummary(metricFilter?: string): TimingSummary[] {
  const summaries: TimingSummary[] = [];
  for (const [metric, samples] of timingBuckets.entries()) {
    if (metricFilter && metric !== metricFilter) continue;
    if (samples.length === 0) continue;
    const sorted = [...samples].sort((a, b) => a - b);
    const sum = samples.reduce((acc, val) => acc + val, 0);
    const mid = Math.floor(sorted.length / 2);
    const medianMs =
      sorted.length % 2 === 1
        ? sorted[mid]!
        : Math.round(((sorted[mid - 1]! + sorted[mid]!) / 2) * 10) / 10;
    const p95Index = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * 0.95));
    summaries.push({
      metric,
      count: samples.length,
      lastMs: samples[samples.length - 1]!,
      medianMs,
      avgMs: Math.round((sum / samples.length) * 10) / 10,
      p95Ms: sorted[p95Index]!,
      maxMs: sorted[sorted.length - 1]!,
    });
  }
  return summaries;
}

export function getDiagEvents(): DiagEvent[] {
  return [...eventBuffer];
}

export function clearDiagnostics(): void {
  timingBuckets.clear();
  eventBuffer.length = 0;
}

export function installGlobalDiagnosticsHandlers(): void {
  if (handlersInstalled || typeof window === 'undefined') return;
  handlersInstalled = true;

  window.addEventListener('error', (event) => {
    recordDiagError('window.error', event.error ?? event.message, {
      lineno: event.lineno,
      colno: event.colno,
    });
  });

  window.addEventListener('unhandledrejection', (event) => {
    recordDiagError('window.unhandledrejection', event.reason);
  });
}

export function exportSanitizedDiagnosticsReport(): string {
  const lines: string[] = [
    'βeta E-Reader Diagnostics (Sanitised)',
    `Generated: ${new Date().toISOString()}`,
    'Privacy: No book titles, text passages, recordings, paths, tokens, or emails.',
    '',
    'Timings:',
  ];

  const summaries = getTimingSummary();
  if (summaries.length === 0) {
    lines.push('  (no timing samples recorded yet)');
  } else {
    for (const s of summaries) {
      lines.push(
        `  ${s.metric}: count=${s.count}, last=${s.lastMs}ms, median=${s.medianMs}ms, avg=${s.avgMs}ms, p95=${s.p95Ms}ms, max=${s.maxMs}ms`,
      );
    }
  }

  lines.push('', `Recent events (${eventBuffer.length}):`);
  if (eventBuffer.length === 0) {
    lines.push('  (none)');
  } else {
    for (const ev of eventBuffer) {
      const metaPart = ev.meta ? ` ${JSON.stringify(ev.meta)}` : '';
      lines.push(
        `  [${ev.timestamp}] ${ev.level.toUpperCase()} ${ev.source}: ${ev.message}${metaPart}`,
      );
    }
  }

  return lines.join('\n');
}
