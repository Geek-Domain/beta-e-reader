// Pure PCM helpers for the Web Audio TTS pipeline.
//
// Decoded MP3 "silence" is dithered ringing (roughly 1e-4 to 1e-3 amplitude),
// not zeros, so speech detection uses an amplitude threshold rather than an
// exact-zero test.

export interface SpeechBounds {
  startSec: number;
  endSec: number;
}

// ~-46 dBFS: above decoder dither/ringing, below any audible speech onset.
const DEFAULT_SILENCE_THRESHOLD = 0.005;
// Pads keep a natural attack/release around the detected speech.
const HEAD_PAD_SEC = 0.02;
const TAIL_PAD_SEC = 0.05;

export const findSpeechBounds = (
  samples: Float32Array,
  sampleRate: number,
  threshold = DEFAULT_SILENCE_THRESHOLD,
): SpeechBounds => {
  if (samples.length === 0 || sampleRate <= 0) {
    return { startSec: 0, endSec: 0 };
  }
  let first = -1;
  for (let i = 0; i < samples.length; i++) {
    if (Math.abs(samples[i]!) > threshold) {
      first = i;
      break;
    }
  }
  if (first === -1) {
    // All silence: play as-is rather than scheduling a zero-length chunk.
    return { startSec: 0, endSec: samples.length / sampleRate };
  }
  let last = first;
  for (let i = samples.length - 1; i >= first; i--) {
    if (Math.abs(samples[i]!) > threshold) {
      last = i;
      break;
    }
  }
  const startSec = Math.max(0, first / sampleRate - HEAD_PAD_SEC);
  const endSec = Math.min(samples.length / sampleRate, (last + 1) / sampleRate + TAIL_PAD_SEC);
  return { startSec, endSec };
};

// ~3ms: below one syllable so it is inaudible on speech, but far longer than a
// single sample so the ramp is smooth.
const EDGE_FADE_SEC = 0.003;

// Ramp the first and last samples to zero, in place.
//
// Speech buffers are cut at an amplitude threshold, not a zero crossing, so
// each begins and ends on a non-zero sample. An AudioBufferSourceNode steps
// straight from/to silence at its edges, and that discontinuity clicks/pops
// between sentences. A short linear fade removes the step without audibly
// touching the speech. Mutates the passed array, so callers pass a buffer they
// own (never a subarray view of the decoded audio).
export const applyEdgeFade = (
  samples: Float32Array,
  sampleRate: number,
  fadeSec = EDGE_FADE_SEC,
): void => {
  const n = Math.min(Math.floor(fadeSec * sampleRate), Math.floor(samples.length / 2));
  if (n <= 0) return;
  const last = samples.length - 1;
  for (let i = 0; i < n; i++) {
    const gain = i / n;
    samples[i]! *= gain;
    samples[last - i]! *= gain;
  }
};

export type SilenceTrimMode = 'off' | 'gentle' | 'podcast';
export type SilenceTimeMapPoint = [compressedSec: number, originalSec: number];

const TRIM_PROFILES: Record<
  Exclude<SilenceTrimMode, 'off'>,
  { minRunSec: number; keepSec: number }
> = {
  gentle: { minRunSec: 0.35, keepSec: 0.18 },
  podcast: { minRunSec: 0.22, keepSec: 0.1 },
};

/**
 * Compress internal silent pauses inside a speech chunk while returning a
 * piecewise-linear monotonic map from compressed output seconds back to the
 * original media seconds so word-level highlights stay aligned.
 */
export const compressInternalSilence = (
  samples: Float32Array,
  sampleRate: number,
  options: { mode?: SilenceTrimMode; threshold?: number } = {},
): { samples: Float32Array; timeMap: SilenceTimeMapPoint[] } => {
  const mode = options.mode ?? 'off';
  const durationSec = sampleRate > 0 ? samples.length / sampleRate : 0;
  if (mode === 'off' || samples.length === 0 || sampleRate <= 0) {
    return {
      samples,
      timeMap: [
        [0, 0],
        [durationSec, durationSec],
      ],
    };
  }
  const threshold = options.threshold ?? DEFAULT_SILENCE_THRESHOLD;
  const profile = TRIM_PROFILES[mode];
  const minRunSamples = Math.max(1, Math.floor(profile.minRunSec * sampleRate));
  const keepSamples = Math.max(1, Math.floor(profile.keepSec * sampleRate));
  const xfadeSamples = Math.max(
    1,
    Math.min(Math.floor(0.005 * sampleRate), Math.floor(keepSamples / 2)),
  );

  // Collect [start, end) ranges of samples to keep.
  const segments: Array<[number, number]> = [];
  let segStart = 0;
  let i = 0;
  while (i < samples.length) {
    if (Math.abs(samples[i]!) > threshold) {
      i += 1;
      continue;
    }
    let j = i;
    while (j < samples.length && Math.abs(samples[j]!) <= threshold) {
      j += 1;
    }
    const runLen = j - i;
    const isInternal = i > 0 && j < samples.length;
    if (isInternal && runLen > minRunSamples) {
      const headKeep = Math.floor(keepSamples / 2);
      const tailKeep = keepSamples - headKeep;
      segments.push([segStart, i + headKeep]);
      segStart = j - tailKeep;
    }
    i = j;
  }
  segments.push([segStart, samples.length]);

  if (segments.length === 1 && segments[0]![0] === 0 && segments[0]![1] === samples.length) {
    return {
      samples,
      timeMap: [
        [0, 0],
        [durationSec, durationSec],
      ],
    };
  }

  let totalOut = 0;
  for (const [s, e] of segments) totalOut += e - s;
  const out = new Float32Array(totalOut);
  const timeMap: SilenceTimeMapPoint[] = [[0, 0]];
  let writePos = 0;

  for (let idx = 0; idx < segments.length; idx += 1) {
    const [s, e] = segments[idx]!;
    const slice = samples.subarray(s, e);
    out.set(slice, writePos);

    // Apply tiny linear crossfade at splice edges to avoid clicks.
    if (idx > 0) {
      const ramp = Math.min(xfadeSamples, slice.length);
      for (let k = 0; k < ramp; k += 1) {
        const g = k / ramp;
        out[writePos + k]! *= g;
      }
    }
    if (idx < segments.length - 1) {
      const ramp = Math.min(xfadeSamples, slice.length);
      for (let k = 0; k < ramp; k += 1) {
        const g = k / ramp;
        out[writePos + slice.length - 1 - k]! *= g;
      }
    }

    writePos += slice.length;
    if (idx === 0 && s > 0) {
      timeMap.push([0, s / sampleRate]);
    }
    timeMap.push([writePos / sampleRate, e / sampleRate]);
  }

  return { samples: out, timeMap };
};

export const mapCompressedTimeToOriginal = (
  compressedSec: number,
  timeMap?: SilenceTimeMapPoint[],
): number => {
  if (!timeMap || timeMap.length < 2) return compressedSec;
  if (compressedSec <= timeMap[0]![0]) return timeMap[0]![1];
  for (let i = 1; i < timeMap.length; i += 1) {
    const [c0, o0] = timeMap[i - 1]!;
    const [c1, o1] = timeMap[i]!;
    if (compressedSec <= c1) {
      const span = c1 - c0;
      if (span <= 0) return o1;
      const ratio = (compressedSec - c0) / span;
      return o0 + ratio * (o1 - o0);
    }
  }
  return timeMap[timeMap.length - 1]![1];
};
