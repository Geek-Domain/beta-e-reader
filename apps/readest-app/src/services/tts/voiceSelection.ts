import type { TTSVoice, TTSVoicesGroup } from './types';

export interface VoiceReadiness {
  offlineReady: boolean;
  available: boolean;
  badgeLabel: 'Offline ready' | 'Online' | 'Offline unavailable';
  suitabilityLabel: string;
}

export interface VoiceResolution {
  voice: TTSVoice | null;
  group: TTSVoicesGroup | null;
  fallbackUsed: boolean;
  unavailableVoiceId?: string;
  reason?: 'offline' | 'unavailable';
}

export interface DialogueVoiceResolution {
  voice: TTSVoice | null;
  group: TTSVoicesGroup | null;
  usedSingleVoiceFallback: boolean;
}

const OFFLINE_ENGINES = new Set(['native-tts', 'web-speech', 'media-overlay']);

function isLocalCustomGroup(group: TTSVoicesGroup, voice: TTSVoice): boolean {
  const idHint = `${group.id} ${group.name} ${voice.id} ${voice.name}`.toLowerCase();
  if (
    idHint.includes('kokoro') ||
    idHint.includes('supertonic') ||
    idHint.includes('pocket') ||
    idHint.includes('personal') ||
    idHint.includes('localhost') ||
    idHint.includes('127.0.0.1')
  ) {
    return true;
  }
  return group.engine === 'native-tts' || group.engine === 'web-speech';
}

export function getVoiceReadiness(
  group: TTSVoicesGroup,
  voice: TTSVoice,
  online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
): VoiceReadiness {
  const offlineReady =
    (group.engine ? OFFLINE_ENGINES.has(group.engine) : false) || isLocalCustomGroup(group, voice);
  const available = !voice.disabled && (offlineReady || online);

  const idHint = `${group.id} ${group.name} ${voice.id} ${voice.name}`.toLowerCase();
  let suitabilityLabel = 'Cloud neural';
  if (group.engine === 'media-overlay') suitabilityLabel = 'Book narration (offline)';
  else if (idHint.includes('pocket') || idHint.includes('personal'))
    suitabilityLabel = 'Personal voice (offline)';
  else if (idHint.includes('kokoro')) suitabilityLabel = 'On-device neural (offline)';
  else if (idHint.includes('supertonic')) suitabilityLabel = 'Lightweight offline';
  else if (offlineReady) suitabilityLabel = 'Device voice (offline)';

  const badgeLabel = offlineReady ? 'Offline ready' : online ? 'Online' : 'Offline unavailable';

  return {
    offlineReady,
    available,
    badgeLabel,
    suitabilityLabel,
  };
}

export function resolveVoiceWithFallback(
  preferredVoiceId: string | undefined,
  groups: TTSVoicesGroup[],
  online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
): VoiceResolution {
  const candidates: Array<{
    group: TTSVoicesGroup;
    voice: TTSVoice;
    readiness: VoiceReadiness;
  }> = [];

  for (const group of groups) {
    for (const voice of group.voices) {
      candidates.push({ group, voice, readiness: getVoiceReadiness(group, voice, online) });
    }
  }

  const trimmedPreferred = preferredVoiceId?.trim();
  if (trimmedPreferred) {
    const exact = candidates.find((c) => c.voice.id === trimmedPreferred);
    if (exact && exact.readiness.available) {
      return { voice: exact.voice, group: exact.group, fallbackUsed: false };
    }
    const availablePool = candidates.filter((c) => c.readiness.available);
    const chosen =
      (!online ? availablePool.find((c) => c.readiness.offlineReady) : undefined) ??
      availablePool[0] ??
      null;
    return {
      voice: chosen?.voice ?? null,
      group: chosen?.group ?? null,
      fallbackUsed: true,
      unavailableVoiceId: trimmedPreferred,
      reason: exact && !online && !exact.readiness.offlineReady ? 'offline' : 'unavailable',
    };
  }

  const firstAvailable =
    (!online
      ? candidates.find((c) => c.readiness.available && c.readiness.offlineReady)
      : undefined) ??
    candidates.find((c) => c.readiness.available) ??
    candidates[0] ??
    null;

  return {
    voice: firstAvailable?.voice ?? null,
    group: firstAvailable?.group ?? null,
    fallbackUsed: false,
  };
}

export function resolveDialogueVoice(
  narratorVoiceId: string | undefined,
  dialogueVoiceId: string | undefined,
  groups: TTSVoicesGroup[],
  online = typeof navigator !== 'undefined' ? navigator.onLine !== false : true,
): DialogueVoiceResolution {
  const narrator = resolveVoiceWithFallback(narratorVoiceId, groups, online);
  const trimmedDialogue = dialogueVoiceId?.trim();
  if (!trimmedDialogue || trimmedDialogue === narrator.voice?.id) {
    return {
      voice: narrator.voice,
      group: narrator.group,
      usedSingleVoiceFallback: false,
    };
  }

  const dialogue = resolveVoiceWithFallback(trimmedDialogue, groups, online);
  if (!dialogue.fallbackUsed && dialogue.voice) {
    return {
      voice: dialogue.voice,
      group: dialogue.group,
      usedSingleVoiceFallback: false,
    };
  }

  return {
    voice: narrator.voice,
    group: narrator.group,
    usedSingleVoiceFallback: true,
  };
}
