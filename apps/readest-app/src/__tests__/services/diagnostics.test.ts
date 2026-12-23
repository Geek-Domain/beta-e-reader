import { afterEach, describe, expect, it } from 'vitest';
import {
  clearDiagnostics,
  exportSanitizedDiagnosticsReport,
  getDiagEvents,
  getTimingSummary,
  recordDiagError,
  recordDiagEvent,
  recordTiming,
  sanitizeDiagText,
  startTimer,
} from '@/services/diagnostics';

describe('diagnostics service', () => {
  afterEach(() => {
    clearDiagnostics();
  });

  it('scrubs emails, paths, tokens, UUIDs, hex IDs, and sensitive metadata keys', () => {
    const scrubbed = sanitizeDiagText(
      'Failed reading C:\\Users\\Alice\\Books\\secret.epub for reader@example.com with Bearer tok_1234567890abcdef and id 550e8400-e29b-41d4-a716-446655440000 hash 0123456789abcdef0123456789abcdef',
    );
    expect(scrubbed).not.toContain('Alice');
    expect(scrubbed).not.toContain('secret.epub');
    expect(scrubbed).not.toContain('reader@example.com');
    expect(scrubbed).not.toContain('tok_1234567890abcdef');
    expect(scrubbed).not.toContain('550e8400');
    expect(scrubbed).not.toContain('0123456789abcdef0123456789abcdef');
    expect(scrubbed).toContain('[redacted-path]');
    expect(scrubbed).toContain('[redacted-email]');
    expect(scrubbed).toContain('[redacted-id]');

    recordDiagError(
      'reader',
      new Error('Cannot open /storage/emulated/0/Download/private-book.pdf'),
      {
        bookTitle: 'Confidential Draft',
        text: 'Private sentence',
        provider: 'kokoro',
        pageCount: 12,
      },
    );
    const events = getDiagEvents();
    expect(events).toHaveLength(1);
    expect(events[0]!.message).toContain('[redacted-path]');
    expect(events[0]!.meta).toEqual({ provider: 'kokoro', pageCount: 12 });
  });

  it('bounds ring buffers and computes median and p95 timings accurately', () => {
    for (let i = 1; i <= 70; i++) {
      recordTiming('page_turn', i * 2);
    }
    for (let i = 1; i <= 140; i++) {
      recordDiagEvent('info', 'test', `event-${i}`);
    }
    const [summary] = getTimingSummary('page_turn');
    expect(summary).toBeDefined();
    expect(summary!.count).toBe(60); // bounded sample count
    expect(summary!.lastMs).toBe(140);
    expect(summary!.medianMs).toBe(81); // middle of [22..140] step 2 -> (80+82)/2
    expect(summary!.maxMs).toBe(140);
    expect(summary!.p95Ms).toBeGreaterThanOrEqual(132);

    expect(getDiagEvents()).toHaveLength(120);

    const stop = startTimer('tts_first_audio');
    const measured = stop({ provider: 'pocket' });
    expect(measured).toBeGreaterThanOrEqual(0);

    const report = exportSanitizedDiagnosticsReport();
    expect(report).toContain('βeta E-Reader Diagnostics (Sanitised)');
    expect(report).toContain('page_turn: count=60');
    expect(report).toContain('median=81ms');
    expect(report).toContain('tts_first_audio:');
  });
});
