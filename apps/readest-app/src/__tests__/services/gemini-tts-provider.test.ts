import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  GEMINI_TTS_BASE_URL,
  GEMINI_TTS_MODELS,
  GEMINI_TTS_VOICES,
  isGeminiTTSService,
  OpenAICompatibleSpeechProvider,
  speechEndpoint,
  wrapPcm16LeAsWav,
} from '@/services/tts/providers/openaiCompatible';
import { SpeechSynthesisFatalError } from '@/services/tts/providers/types';
import { formatVoicePreviewError } from '@/services/tts/voicePreview';
import type { CustomTTSService } from '@/types/customTTS';

const fetchMock = vi.fn();

vi.mock('@/services/ai/utils/httpFetch', () => ({
  getAIFetch: () => fetchMock,
}));

const geminiService = (overrides: Partial<CustomTTSService> = {}): CustomTTSService => ({
  id: 'gem-1',
  name: 'Gemini TTS',
  baseUrl: GEMINI_TTS_BASE_URL,
  apiKey: 'AIzaSyFakeKey1234567890',
  model: GEMINI_TTS_MODELS[0],
  addedAt: 0,
  updatedAt: 0,
  ...overrides,
});

describe('Gemini TTS BYOK provider', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it('detects native Gemini TTS endpoints and excludes /openai compatibility route', () => {
    expect(isGeminiTTSService({ baseUrl: GEMINI_TTS_BASE_URL, model: GEMINI_TTS_MODELS[0] })).toBe(
      true,
    );
    expect(
      isGeminiTTSService({
        baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
        model: 'tts-1',
      }),
    ).toBe(false);
    expect(isGeminiTTSService({ baseUrl: 'https://api.openai.com/v1', model: 'tts-1' })).toBe(
      false,
    );
    expect(speechEndpoint(geminiService())).toBe(
      `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_TTS_MODELS[0]}:generateContent`,
    );
  });

  it('wraps raw 16-bit LE PCM into a valid 44-byte RIFF/WAVE header', () => {
    const pcm = new Uint8Array([0x01, 0x00, 0x02, 0x00, 0xff, 0x7f, 0x00, 0x80]);
    const wav = wrapPcm16LeAsWav(pcm, 24000, 1);
    const bytes = new Uint8Array(wav);
    const view = new DataView(wav);
    expect(bytes.byteLength).toBe(44 + pcm.byteLength);
    expect(String.fromCharCode(...bytes.subarray(0, 4))).toBe('RIFF');
    expect(String.fromCharCode(...bytes.subarray(8, 12))).toBe('WAVE');
    expect(view.getUint32(4, true)).toBe(36 + pcm.byteLength);
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(24, true)).toBe(24000);
    expect(view.getUint16(34, true)).toBe(16);
    expect(view.getUint32(40, true)).toBe(pcm.byteLength);
    expect([...bytes.subarray(44)]).toEqual([...pcm]);
  });

  it('returns the 30 official prebuilt Gemini voices when none are typed', async () => {
    const provider = new OpenAICompatibleSpeechProvider(
      () => [geminiService()],
      async () => true,
    );
    const voices = await provider.getAllVoices();
    expect(GEMINI_TTS_VOICES).toHaveLength(30);
    expect(voices).toHaveLength(30);
    expect(voices[0]?.id).toBe('gem-1:Zephyr');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts to :generateContent with x-goog-api-key header (never in URL) and wraps L16 PCM as WAV', async () => {
    const pcm = new Uint8Array([10, 0, 20, 0, 30, 0, 40, 0]);
    const b64 = btoa(String.fromCharCode(...pcm));
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { data: b64, mimeType: 'audio/L16;codec=pcm;rate=24000' } }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    const provider = new OpenAICompatibleSpeechProvider(
      () => [geminiService({ instructions: 'Read warmly' })],
      async () => true,
    );
    const result = await provider.synthesize(
      { lang: 'en', text: 'Hello world.', voice: 'gem-1:Kore', pitch: 1 },
      new AbortController().signal,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchMock.mock.calls[0]!;
    expect(String(calledUrl)).not.toContain('AIza');
    expect(String(calledUrl)).toContain(':generateContent');
    expect(init.headers['x-goog-api-key']).toBe('AIzaSyFakeKey1234567890');
    const body = JSON.parse(String(init.body));
    expect(body.generationConfig.responseModalities).toEqual(['AUDIO']);
    expect(body.generationConfig.speechConfig.voiceConfig.prebuiltVoiceConfig.voiceName).toBe(
      'Kore',
    );
    expect(body.contents[0].parts[0].text).toBe('Read warmly:\nHello world.');

    const wavBytes = new Uint8Array(result.audio);
    expect(String.fromCharCode(...wavBytes.subarray(0, 4))).toBe('RIFF');
    expect(wavBytes.byteLength).toBe(44 + pcm.byteLength);
  });

  it('throws SpeechSynthesisFatalError when API key is missing or HTTP 401, and transient Error on 429', async () => {
    const missingKeyProvider = new OpenAICompatibleSpeechProvider(
      () => [geminiService({ apiKey: '' })],
      async () => true,
    );
    await expect(
      missingKeyProvider.synthesize(
        { lang: 'en', text: 'Hi', voice: 'gem-1:Kore', pitch: 1 },
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(SpeechSynthesisFatalError);

    fetchMock.mockResolvedValueOnce(new Response('bad key', { status: 401 }));
    const provider = new OpenAICompatibleSpeechProvider(
      () => [geminiService()],
      async () => true,
    );
    await expect(
      provider.synthesize(
        { lang: 'en', text: 'Hi', voice: 'gem-1:Kore', pitch: 1 },
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(SpeechSynthesisFatalError);

    fetchMock.mockResolvedValueOnce(new Response('quota', { status: 429 }));
    await expect(
      provider.synthesize(
        { lang: 'en', text: 'Hi', voice: 'gem-1:Kore', pitch: 1 },
        new AbortController().signal,
      ),
    ).rejects.not.toBeInstanceOf(SpeechSynthesisFatalError);
  });

  it('redacts Google AIza API keys in voice preview errors', () => {
    const formatted = formatVoicePreviewError(
      new Error('Gemini TTS: HTTP 403 invalid key AIzaSySecretKey123456'),
      'custom-tts',
    );
    expect(formatted).not.toContain('SecretKey');
    expect(formatted).toContain('HTTP 403');
  });
});
