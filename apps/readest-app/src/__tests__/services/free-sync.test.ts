import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createEncryptedBackup,
  decryptAndVerifyBackup,
  mergeSyncPayloads,
  type EncryptedBackupPayload,
} from '@/services/encryptedBackup';
import { runFreeSyncCycle, type FreeSyncConfig } from '@/services/sync/freeSync';

const fetchMock = vi.fn();

vi.mock('@/services/ai/utils/httpFetch', () => ({
  getAIFetch: () => fetchMock,
}));

const basePayload = (overrides: Partial<EncryptedBackupPayload> = {}): EncryptedBackupPayload => ({
  schemaVersion: 2,
  createdAt: '2026-12-27T10:00:00.000Z',
  books: [],
  notes: [],
  preferences: {},
  progress: [],
  pronunciationRules: [],
  ...overrides,
});

describe('free cross-device sync & encrypted backup v2', () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it('round-trips schema v2 encrypted payloads and stays compatible with v1', async () => {
    const v1 = basePayload({ schemaVersion: 1 });
    const env1 = await createEncryptedBackup(v1, 'strong-passphrase');
    const dec1 = await decryptAndVerifyBackup(env1, 'strong-passphrase');
    expect(dec1.schemaVersion).toBe(1);

    const v2 = basePayload({
      bookConfigs: {
        h1: { progress: [3, 10], updatedAt: 200, booknotes: [] },
      },
      personalVoices: [{ id: 'v1', name: 'Test', createdAt: 100, excerptWavBase64: 'UklGRg==' }],
    });
    const env2 = await createEncryptedBackup(v2, 'strong-passphrase');
    const dec2 = await decryptAndVerifyBackup(env2, 'strong-passphrase');
    expect(dec2.schemaVersion).toBe(2);
    expect(dec2.bookConfigs?.['h1']?.progress).toEqual([3, 10]);
    expect(dec2.personalVoices?.[0]?.id).toBe('v1');
  });

  it('merges books, highlights with tombstones, progress, pronunciation rules, and voices', () => {
    const local = basePayload({
      books: [{ hash: 'b1', title: 'Local Old', updatedAt: 100 }],
      progress: [{ hash: 'b1', progress: [2, 10], updatedAt: 100 }],
      pronunciationRules: [
        {
          id: 'r1',
          scope: 'library',
          pattern: 'foo',
          replacement: 'bar',
          enabled: true,
          isRegex: false,
          order: 1,
          updatedAt: 100,
        },
        {
          id: 'r2',
          scope: 'library',
          pattern: 'old',
          replacement: 'gone',
          enabled: true,
          isRegex: false,
          order: 2,
          updatedAt: 300,
          deletedAt: 300,
        },
      ],
      bookConfigs: {
        b1: {
          updatedAt: 100,
          booknotes: [
            {
              id: 'n1',
              type: 'annotation',
              cfi: 'c1',
              text: 'A',
              note: '',
              createdAt: 10,
              updatedAt: 10,
            },
            {
              id: 'n2',
              type: 'bookmark',
              cfi: 'c2',
              text: 'B',
              note: '',
              createdAt: 10,
              updatedAt: 50,
              deletedAt: 50,
            },
          ],
        },
      },
      personalVoices: [{ id: 'v1', name: 'One', createdAt: 100, excerptWavBase64: 'AAAA' }],
    });

    const remote = basePayload({
      books: [{ hash: 'b1', title: 'Remote New', updatedAt: 250 }],
      progress: [{ hash: 'b1', progress: [7, 10], updatedAt: 250 }],
      pronunciationRules: [
        {
          id: 'r2',
          scope: 'library',
          pattern: 'old',
          replacement: 'gone',
          enabled: true,
          isRegex: false,
          order: 2,
          updatedAt: 100,
        },
        {
          id: 'r3',
          scope: 'library',
          pattern: 'baz',
          replacement: 'qux',
          enabled: true,
          isRegex: false,
          order: 3,
          updatedAt: 150,
        },
      ],
      bookConfigs: {
        b1: {
          updatedAt: 200,
          booknotes: [
            {
              id: 'n2',
              type: 'bookmark',
              cfi: 'c2',
              text: 'B',
              note: '',
              createdAt: 10,
              updatedAt: 20,
            },
            {
              id: 'n3',
              type: 'annotation',
              cfi: 'c3',
              text: 'C',
              note: '',
              createdAt: 30,
              updatedAt: 30,
            },
          ],
        },
      },
      personalVoices: [{ id: 'v2', name: 'Two', createdAt: 120, excerptWavBase64: 'BBBB' }],
    });

    const { merged, stats } = mergeSyncPayloads(local, remote);
    expect(merged.books[0]?.['title']).toBe('Remote New');
    expect(merged.progress[0]?.['progress']).toEqual([7, 10]);
    expect(merged.pronunciationRules.find((r) => r.id === 'r2')?.deletedAt).toBe(300);
    expect(merged.pronunciationRules.find((r) => r.id === 'r3')?.replacement).toBe('qux');
    expect(merged.bookConfigs?.['b1']?.booknotes?.find((n) => n.id === 'n2')?.deletedAt).toBe(50);
    expect(merged.bookConfigs?.['b1']?.booknotes?.find((n) => n.id === 'n3')?.text).toBe('C');
    expect(stats.voicesMerged).toBe(2);
  });

  it('aborts fail-closed on wrong passphrase without overwriting remote bundle', async () => {
    const remoteEnv = await createEncryptedBackup(basePayload(), 'correct-pass');
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(remoteEnv), { status: 200 }));
    const config: FreeSyncConfig = {
      provider: 'http',
      url: 'http://100.70.194.14:8090/sync',
      remoteFileName: 'beta-e-reader-sync.enc.json',
      passphrase: 'wrong-password',
      includeClonedVoices: false,
    };
    const res = await runFreeSyncCycle({
      config,
      captureLocal: () => basePayload(),
      applyMerged: () => {},
    });
    expect(res.ok).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1); // Only GET, never PUT.
  });

  it('runs first sync PUT cleanly on Google Drive appDataFolder 404', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ files: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ files: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 'file-1' }), { status: 200 }));
    const config: FreeSyncConfig = {
      provider: 'gdrive-byok',
      url: '',
      bearerToken: 'ya29.fake-token',
      remoteFileName: 'beta-e-reader-sync.enc.json',
      passphrase: 'valid-passphrase',
      includeClonedVoices: false,
    };
    const res = await runFreeSyncCycle({
      config,
      captureLocal: () => basePayload({ books: [{ hash: 'b1', title: 'Test' }] }),
      applyMerged: () => {},
    });
    expect(res.ok).toBe(true);
    expect(res.firstSync).toBe(true);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('spaces=appDataFolder');
    expect(String(fetchMock.mock.calls[2]?.[1]?.body)).toContain('appDataFolder');
  });
});
