import { describe, expect, it } from 'vitest';
import type { TTSVoicesGroup } from '@/services/tts/types';
import {
  getVoiceReadiness,
  resolveDialogueVoice,
  resolveVoiceWithFallback,
} from '@/services/tts/voiceSelection';

const SAMPLE_GROUPS: TTSVoicesGroup[] = [
  {
    id: 'edge',
    name: 'Edge TTS',
    engine: 'edge-tts',
    voices: [{ id: 'en-GB-LibbyNeural', name: 'Libby', lang: 'en-GB', gender: 'female' }],
  },
  {
    id: 'kokoro',
    name: 'Kokoro Expressive (offline)',
    engine: 'custom-tts',
    voices: [{ id: 'af_bella', name: 'Bella', lang: 'en-US', gender: 'female' }],
  },
  {
    id: 'native',
    name: 'Device',
    engine: 'native-tts',
    voices: [{ id: 'sys-en', name: 'System Voice', lang: 'en-US' }],
  },
];

describe('voiceSelection & readiness fallback', () => {
  it('classifies offline-ready local engines vs cloud engines cleanly', () => {
    const edgeReadinessOnline = getVoiceReadiness(
      SAMPLE_GROUPS[0]!,
      SAMPLE_GROUPS[0]!.voices[0]!,
      true,
    );
    expect(edgeReadinessOnline.offlineReady).toBe(false);
    expect(edgeReadinessOnline.available).toBe(true);
    expect(edgeReadinessOnline.badgeLabel).toBe('Online');

    const edgeOffline = getVoiceReadiness(SAMPLE_GROUPS[0]!, SAMPLE_GROUPS[0]!.voices[0]!, false);
    expect(edgeOffline.available).toBe(false);
    expect(edgeOffline.badgeLabel).toBe('Offline unavailable');

    const kokoroReadiness = getVoiceReadiness(
      SAMPLE_GROUPS[1]!,
      SAMPLE_GROUPS[1]!.voices[0]!,
      false,
    );
    expect(kokoroReadiness.offlineReady).toBe(true);
    expect(kokoroReadiness.available).toBe(true);
    expect(kokoroReadiness.badgeLabel).toBe('Offline ready');
    expect(kokoroReadiness.suitabilityLabel).toBe('On-device neural (offline)');
  });

  it('falls back visibly to an available offline voice when preferred voice is unavailable', () => {
    const resOnline = resolveVoiceWithFallback('en-GB-LibbyNeural', SAMPLE_GROUPS, true);
    expect(resOnline.fallbackUsed).toBe(false);
    expect(resOnline.voice?.id).toBe('en-GB-LibbyNeural');

    const resOffline = resolveVoiceWithFallback('en-GB-LibbyNeural', SAMPLE_GROUPS, false);
    expect(resOffline.fallbackUsed).toBe(true);
    expect(resOffline.reason).toBe('offline');
    expect(resOffline.voice?.id).toBe('af_bella');
  });

  it('resolves dialogue voice and falls back cleanly to single narrator voice', () => {
    const active = resolveDialogueVoice('af_bella', 'en-GB-LibbyNeural', SAMPLE_GROUPS, true);
    expect(active.usedSingleVoiceFallback).toBe(false);
    expect(active.voice?.id).toBe('en-GB-LibbyNeural');

    const offlineFallback = resolveDialogueVoice(
      'af_bella',
      'en-GB-LibbyNeural',
      SAMPLE_GROUPS,
      false,
    );
    expect(offlineFallback.usedSingleVoiceFallback).toBe(true);
    expect(offlineFallback.voice?.id).toBe('af_bella');
  });
});
