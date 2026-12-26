// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const edgeProtocols: string[] = [];
const createAudioDataMock = vi.hoisted(() => vi.fn());
const getAccessTokenMock = vi.hoisted(() => vi.fn(async () => 'token'));
const isTauriAppPlatformMock = vi.hoisted(() => vi.fn(() => false));

vi.mock('@/libs/edgeTTS', () => ({
  EdgeSpeechTTS: class {
    constructor(protocol = 'wss') {
      edgeProtocols.push(protocol);
    }
    createAudioData = createAudioDataMock;
  },
}));

vi.mock('@/services/environment', () => ({
  isTauriAppPlatform: isTauriAppPlatformMock,
}));

vi.mock('@/store/settingsStore', () => ({
  useSettingsStore: {
    getState: () => ({ settings: { globalViewSettings: { ttsRate: 1.0 } } }),
  },
}));

vi.mock('@/utils/access', () => ({
  getAccessToken: getAccessTokenMock,
}));

vi.mock('@/services/tts/NativeTTSClient', () => ({
  NativeTTSClient: class {},
}));

vi.mock('@/services/tts/TTSSessionManager', () => ({
  asTTSController: () => null,
  ttsSessionManager: { getActiveSession: () => null },
}));

vi.mock('@/services/tts/providers/readest', () => ({
  fetchReadestVoicePreview: vi.fn(),
}));

import { formatVoicePreviewError, playVoicePreview } from '@/services/tts/voicePreview';

class FakeAudio {
  src = '';
  defaultPlaybackRate = 1;
  playbackRate = 1;
  onplaying: (() => void) | null = null;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  pause() {}
  play() {
    queueMicrotask(() => {
      this.onplaying?.();
      this.onended?.();
    });
    return Promise.resolve();
  }
}

beforeEach(() => {
  edgeProtocols.length = 0;
  createAudioDataMock.mockReset();
  getAccessTokenMock.mockReset().mockResolvedValue('token');
  isTauriAppPlatformMock.mockReset().mockReturnValue(false);
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('URL', {
    ...URL,
    createObjectURL: vi.fn(() => 'blob:preview'),
    revokeObjectURL: vi.fn(),
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it('plays Edge TTS voice previews over free wss when Building Hub mode is enabled', async () => {
  vi.stubEnv('NEXT_PUBLIC_BUILDING_HUB', 'true');
  createAudioDataMock.mockResolvedValue({ data: new ArrayBuffer(8), boundaries: [] });
  const onStart = vi.fn();
  const controller = new AbortController();

  await playVoicePreview(
    {
      engine: 'edge-tts',
      voiceId: 'en-GB-LibbyNeural',
      lang: 'en-GB',
      text: 'Hello from Building Hub Reader.',
    },
    controller.signal,
    { onStart },
  );

  expect(edgeProtocols).toEqual(['wss']);
  expect(createAudioDataMock).toHaveBeenCalledWith(
    {
      lang: 'en-GB',
      text: 'Hello from Building Hub Reader.',
      voice: 'en-GB-LibbyNeural',
      rate: 1,
      pitch: 1,
    },
    controller.signal,
  );
  expect(onStart).toHaveBeenCalledTimes(1);
});

it('retries transient wss errors in synthesizeEdge and succeeds without https proxy fallback', async () => {
  vi.stubEnv('NEXT_PUBLIC_BUILDING_HUB', 'true');
  vi.useFakeTimers();
  createAudioDataMock
    .mockRejectedValueOnce(new Error('WebSocket error occurred: 429 Too Many Requests'))
    .mockResolvedValueOnce({ data: new ArrayBuffer(8), boundaries: [] });
  const onStart = vi.fn();

  const promise = playVoicePreview(
    {
      engine: 'edge-tts',
      voiceId: 'en-NG-AbeoNeural',
      lang: 'en-NG',
      text: 'Hello from Building Hub Reader.',
    },
    new AbortController().signal,
    { onStart },
  );
  await vi.runAllTimersAsync();
  await promise;

  expect(edgeProtocols).toEqual(['wss', 'wss']);
  expect(createAudioDataMock).toHaveBeenCalledTimes(2);
  expect(getAccessTokenMock).not.toHaveBeenCalled();
  expect(onStart).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});

it('stops retrying immediately when signal aborts and never falls back to https in Building Hub', async () => {
  vi.stubEnv('NEXT_PUBLIC_BUILDING_HUB', 'true');
  const controller = new AbortController();
  createAudioDataMock.mockImplementation(async () => {
    controller.abort();
    throw new Error('WebSocket error occurred: offline');
  });

  await expect(
    playVoicePreview(
      {
        engine: 'edge-tts',
        voiceId: 'en-GB-LibbyNeural',
        lang: 'en-GB',
        text: 'Hello from Building Hub Reader.',
      },
      controller.signal,
    ),
  ).rejects.toThrow('WebSocket error occurred: offline');

  expect(edgeProtocols).toEqual(['wss']);
  expect(createAudioDataMock).toHaveBeenCalledTimes(1);
  expect(getAccessTokenMock).not.toHaveBeenCalled();
});

it('formats actionable custom TTS preview errors and redacts secrets', () => {
  expect(formatVoicePreviewError(new Error('DAILY_QUOTA_EXCEEDED'))).toBe(
    "You have used today's voice previews. Try again tomorrow",
  );
  expect(formatVoicePreviewError(new Error('NOT_AUTHENTICATED'))).toBe(
    'Please log in to use advanced TTS features',
  );
  expect(formatVoicePreviewError(new Error('BUSY'))).toBe(
    'Voices are busy right now. Try again in a moment',
  );

  expect(
    formatVoicePreviewError(
      new Error('OpenAI: HTTP 401 Invalid key sk-1234567890abcdef Bearer abc.def.ghi'),
      'custom-tts',
    ),
  ).toBe('OpenAI: Missing or invalid API key (HTTP 401). Open Custom TTS Services and tap Test.');
  expect(formatVoicePreviewError(new Error('OpenAI: HTTP 403 Forbidden'), 'custom-tts')).toBe(
    'OpenAI: Missing or invalid API key (HTTP 403). Open Custom TTS Services and tap Test.',
  );
  expect(formatVoicePreviewError(new Error('OpenAI: HTTP 429 Quota exceeded'), 'custom-tts')).toBe(
    'OpenAI: API quota or rate limit exceeded (HTTP 429). Check your API billing credits.',
  );
  expect(formatVoicePreviewError(new Error('OpenAI: HTTP 404 Not Found'), 'custom-tts')).toBe(
    'OpenAI: Endpoint or model not found (HTTP 404). Check Base URL and Model.',
  );
  expect(
    formatVoicePreviewError(new Error('OpenAI: HTTP 500 Internal Server Error'), 'custom-tts'),
  ).toBe('OpenAI: Request failed (HTTP 500). Tap Test in Custom TTS Services for details.');
  expect(formatVoicePreviewError(new Error('Failed to fetch'), 'custom-tts')).toBe(
    'Custom TTS service unreachable. Check Base URL and network, then tap Test.',
  );
  expect(formatVoicePreviewError(new Error('OpenAI: HTTP 401'), 'edge-tts')).toBe(
    "Couldn't play this voice",
  );
  expect(
    formatVoicePreviewError(
      new Error('OpenAI: HTTP 401 Bearer secretToken123 sk-abcdef1234567890'),
      'custom-tts',
    ),
  ).not.toMatch(/secretToken123|sk-abcdef/);
});
