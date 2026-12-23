import { describe, expect, it } from 'vitest';
import { exportSanitizedDiagnosticsReport } from '@/services/diagnostics';
import {
  createEncryptedBackup,
  decryptAndVerifyBackup,
  restoreEncryptedBackupAtomically,
  type EncryptedBackupPayload,
} from '@/services/encryptedBackup';

const FIXTURE_PAYLOAD: EncryptedBackupPayload = {
  schemaVersion: 1,
  createdAt: '2026-12-23T22:00:00.000Z',
  books: [{ hash: 'book-1', title: 'Reforming the Unreformable' }],
  notes: [{ id: 'note-1', text: 'Fiscal transparency chapter' }],
  preferences: { theme: 'emerald', ttsVoice: 'af_bella' },
  progress: [{ hash: 'book-1', location: 'epubcfi(/6/4!/4/2)' }],
  pronunciationRules: [
    {
      id: 'rule-usaid',
      scope: 'library',
      pattern: 'USAID',
      replacement: 'U S Aid',
      enabled: true,
      isRegex: false,
      order: 1,
      onlyForTTS: true,
      wholeWord: true,
      caseSensitive: true,
    },
  ],
};

describe('encryptedBackup service', () => {
  it('encrypts with AES-256-GCM + PBKDF2 and restores exact books, notes, prefs, progress, and TTS rules', async () => {
    const envelope = await createEncryptedBackup(FIXTURE_PAYLOAD, 'strong-passphrase-99');
    expect(envelope.cipher).toBe('AES-GCM');
    expect(envelope.kdf).toBe('PBKDF2-SHA256');
    expect(JSON.stringify(envelope)).not.toContain('Reforming the Unreformable');
    expect(JSON.stringify(envelope)).not.toContain('strong-passphrase-99');

    const restored = await decryptAndVerifyBackup(envelope, 'strong-passphrase-99');
    expect(restored).toEqual(FIXTURE_PAYLOAD);
    expect(exportSanitizedDiagnosticsReport()).not.toContain('strong-passphrase-99');
  });

  it('rejects wrong password or corrupt/truncated archives without touching existing data', async () => {
    const envelope = await createEncryptedBackup(FIXTURE_PAYLOAD, 'correct-horse-battery');
    let liveState: EncryptedBackupPayload = {
      schemaVersion: 1,
      createdAt: '2026-12-23T00:00:00.000Z',
      books: [{ hash: 'existing', title: 'Existing Shelf Book' }],
      notes: [],
      preferences: { ttsVoice: 'existing-voice' },
      progress: [],
      pronunciationRules: [],
    };

    const wrongPass = await restoreEncryptedBackupAtomically({
      rawEnvelope: envelope,
      password: 'wrong-password',
      captureSnapshot: () => liveState,
      applyPayload: (p) => {
        liveState = p;
      },
    });
    expect(wrongPass.ok).toBe(false);
    expect(wrongPass.error).toBe('BACKUP_WRONG_PASSWORD_OR_CORRUPT');
    expect(liveState.books[0]!['hash']).toBe('existing');

    const corruptRes = await restoreEncryptedBackupAtomically({
      rawEnvelope: { ...envelope, ciphertextB64: 'AAAA' },
      password: 'correct-horse-battery',
      captureSnapshot: () => liveState,
      applyPayload: (p) => {
        liveState = p;
      },
    });
    expect(corruptRes.ok).toBe(false);
    expect(liveState.books[0]!['hash']).toBe('existing');
  });

  it('rolls back cleanly if applyPayload fails midway (e.g. low storage QuotaExceededError)', async () => {
    const envelope = await createEncryptedBackup(FIXTURE_PAYLOAD, 'backup-key-2026');
    let liveState: EncryptedBackupPayload = {
      schemaVersion: 1,
      createdAt: '2026-12-23T00:00:00.000Z',
      books: [{ hash: 'orig', title: 'Original Book' }],
      notes: [],
      preferences: { fontSize: 16 },
      progress: [],
      pronunciationRules: [],
    };

    let applyCount = 0;
    const failedApply = await restoreEncryptedBackupAtomically({
      rawEnvelope: envelope,
      password: 'backup-key-2026',
      captureSnapshot: () => structuredClone(liveState),
      applyPayload: (p) => {
        applyCount++;
        if (applyCount === 1) {
          // Simulate partial write before storage full
          liveState = { ...p, books: [] };
          throw new Error('QuotaExceededError: low storage');
        }
        liveState = p;
      },
    });

    expect(failedApply.ok).toBe(false);
    expect(failedApply.rolledBack).toBe(true);
    expect(failedApply.error).toContain('QuotaExceededError');
    expect(liveState.books[0]!['hash']).toBe('orig');
  });
});
