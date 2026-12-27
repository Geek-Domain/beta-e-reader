import { afterEach, describe, expect, it, vi } from 'vitest';
import { compressInternalSilence, mapCompressedTimeToOriginal } from '@/services/tts/pcm';
import { WebAudioPlayer, type TTSAudioContext } from '@/services/tts/WebAudioPlayer';
import { TTSSessionManager } from '@/services/tts/TTSSessionManager';

describe('silence trimming, WebAudio gain, and sleep fade-out', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('compresses long internal pauses and preserves monotonic word-time mapping', () => {
    const sampleRate = 1000;
    // 0.3s speech + 0.8s silence + 0.3s speech = 1.4s
    const samples = new Float32Array(1400);
    samples.fill(0.5, 0, 300);
    samples.fill(0.0, 300, 1100);
    samples.fill(0.5, 1100, 1400);

    const off = compressInternalSilence(samples, sampleRate, { mode: 'off' });
    expect(off.samples.length).toBe(1400);

    const gentle = compressInternalSilence(samples, sampleRate, { mode: 'gentle' });
    const podcast = compressInternalSilence(samples, sampleRate, { mode: 'podcast' });
    expect(gentle.samples.length).toBeLessThan(samples.length);
    expect(podcast.samples.length).toBeLessThan(gentle.samples.length);

    // Check monotonic mapping back to original media time.
    const tStart = mapCompressedTimeToOriginal(0, gentle.timeMap);
    const tMid = mapCompressedTimeToOriginal(0.2, gentle.timeMap);
    const tEnd = mapCompressedTimeToOriginal(gentle.samples.length / sampleRate, gentle.timeMap);
    expect(tStart).toBeCloseTo(0, 3);
    expect(tMid).toBeLessThanOrEqual(tEnd);
    expect(tEnd).toBeCloseTo(1.4, 2);
  });

  it('supports contexts with and without createGain() safely', async () => {
    const minimalCtx: TTSAudioContext = {
      currentTime: 0,
      state: 'running',
      destination: { kind: 'dest' },
      onstatechange: null,
      resume: async () => {},
      suspend: async () => {},
      close: async () => {},
      createBufferSource: () => ({
        buffer: null,
        onended: null,
        connect: vi.fn(),
        disconnect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      }),
      createBuffer: (_c, len, sr) => ({
        sampleRate: sr,
        length: len,
        duration: len / sr,
        getChannelData: () => new Float32Array(len),
        copyToChannel: () => {},
      }),
      decodeAudioData: async () => ({
        sampleRate: 1000,
        length: 100,
        duration: 0.1,
        getChannelData: () => new Float32Array(100),
        copyToChannel: () => {},
      }),
    };

    const playerNoGain = new WebAudioPlayer(() => minimalCtx);
    await playerNoGain.ensureContext();
    expect(() => playerNoGain.setVolume(0.5)).not.toThrow();
    expect(() => playerNoGain.fadeVolume(0, 5)).not.toThrow();
    await playerNoGain.shutdown();

    const linearRampToValueAtTime = vi.fn();
    const setValueAtTime = vi.fn();
    const cancelScheduledValues = vi.fn();
    const gainNode = {
      gain: { value: 1, linearRampToValueAtTime, setValueAtTime, cancelScheduledValues },
      connect: vi.fn(),
    };
    const gainCtx: TTSAudioContext = {
      ...minimalCtx,
      createGain: () => gainNode,
    };
    const playerWithGain = new WebAudioPlayer(() => gainCtx);
    await playerWithGain.ensureContext();
    playerWithGain.fadeVolume(0, 10);
    expect(linearRampToValueAtTime).toHaveBeenCalledWith(0, 10);
    await playerWithGain.shutdown();
  });

  it('triggers sleep fade-out before timeout and restores volume on extendSleepTimer', () => {
    vi.useFakeTimers();
    const mgr = new TTSSessionManager();
    const fadeOut = vi.fn();
    const restoreVolume = vi.fn();
    const fakeCtrl = {
      kind: 'tts' as const,
      state: 'playing',
      stop: vi.fn(async () => {}),
      fadeOut,
      restoreVolume,
      addEventListener: () => {},
      removeEventListener: () => {},
      getLocation: () => null,
      stopAtChapterEnd: false,
    };
    mgr.claim('hash-0', fakeCtrl as never, {
      bookKey: 'hash-0',
      title: 'Test',
      author: 'Author',
      coverImageUrl: null,
      metadataMode: 'sentence',
    });

    mgr.setSleepFadeOut(true);
    mgr.setSleepTimer(30);
    // Fade starts at 30 - min(15, floor(30/3)) = 20s
    vi.advanceTimersByTime(19_900);
    expect(fadeOut).not.toHaveBeenCalled();
    vi.advanceTimersByTime(200);
    expect(fadeOut).toHaveBeenCalledWith(10);

    mgr.extendSleepTimer(300);
    expect(restoreVolume).toHaveBeenCalled();
    expect(mgr.getSleepTimer()?.timeoutSec).toBeGreaterThanOrEqual(300);
  });
});
