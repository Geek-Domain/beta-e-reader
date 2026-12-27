'use client';

import React, { useState } from 'react';
import { useTranslation } from '@/hooks/useTranslation';
import { useLibraryStore } from '@/store/libraryStore';
import { useSettingsStore } from '@/store/settingsStore';
import { useBookDataStore } from '@/store/bookDataStore';
import { useProofreadStore } from '@/store/proofreadStore';
import {
  listPersonalVoices,
  savePersonalVoice,
  type PersonalVoice,
} from '@/services/tts/personalVoice';
import type {
  EncryptedBackupPayload,
  SyncedBookConfig,
  SyncedPersonalVoice,
} from '@/services/encryptedBackup';
import {
  loadFreeSyncConfig,
  runFreeSyncCycle,
  saveFreeSyncConfig,
  testFreeSyncConnection,
  type FreeSyncConfig,
  type FreeSyncProviderKind,
} from '@/services/sync/freeSync';
import type { Book, BookConfig, ProofreadRule } from '@/types/book';
import { BoxedList } from './primitives';

const MAX_EXCERPT_BYTES = 720_044;

const blobToBase64 = async (blob: Blob): Promise<string> => {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
};

const base64ToWavBlob = (b64: string): Blob => {
  const binary = atob(b64);
  const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: 'audio/wav' });
};

export async function captureSyncPayload(
  includeClonedVoices: boolean,
): Promise<EncryptedBackupPayload> {
  const libraryState = useLibraryStore.getState?.();
  const settingsState = useSettingsStore.getState?.();
  const bookDataState = useBookDataStore.getState?.();
  const allGlobalRules: ProofreadRule[] =
    settingsState?.settings?.globalViewSettings?.proofreadRules ?? [];

  const books = (libraryState?.library ?? []).map((b) => ({
    hash: b.hash,
    title: b.title,
    author: b.author,
    groupId: b.groupId,
    groupName: b.groupName,
    progress: b.progress,
    readingStatus: b.readingStatus,
    updatedAt: b.updatedAt,
    deletedAt: b.deletedAt,
  }));

  const progress = (libraryState?.library ?? [])
    .filter((b) => Array.isArray(b.progress))
    .map((b) => ({ hash: b.hash, progress: b.progress, updatedAt: b.updatedAt }));

  const bookConfigs: Record<string, SyncedBookConfig> = {};
  const flatNotes: Array<Record<string, unknown>> = [];
  for (const data of Object.values(bookDataState?.booksData ?? {})) {
    const hash = data?.book?.hash;
    const cfg = data?.config;
    if (!hash || !cfg) continue;
    bookConfigs[hash] = {
      progress: cfg.progress,
      location: cfg.location,
      xpointer: cfg.xpointer,
      updatedAt: cfg.updatedAt,
      booknotes: cfg.booknotes ?? [],
      proofreadRules: cfg.viewSettings?.proofreadRules ?? [],
    };
    for (const note of cfg.booknotes ?? []) {
      flatNotes.push({ ...note, bookHash: hash });
    }
  }

  let personalVoices: SyncedPersonalVoice[] | undefined;
  if (includeClonedVoices) {
    try {
      const voices = await listPersonalVoices();
      const exported: SyncedPersonalVoice[] = [];
      for (const v of voices) {
        if (v.excerpt && v.excerpt.size <= MAX_EXCERPT_BYTES) {
          exported.push({
            id: v.id,
            name: v.name,
            createdAt: v.createdAt,
            updatedAt: v.createdAt,
            duration: v.duration,
            excerptWavBase64: await blobToBase64(v.excerpt),
          });
        }
      }
      personalVoices = exported;
    } catch {
      personalVoices = [];
    }
  }

  return {
    schemaVersion: 2,
    createdAt: new Date().toISOString(),
    books,
    notes: flatNotes,
    preferences: {
      globalViewSettings: settingsState?.settings?.globalViewSettings ?? {},
    },
    progress,
    pronunciationRules: allGlobalRules,
    bookConfigs,
    ...(personalVoices ? { personalVoices } : {}),
  };
}

export async function applySyncPayload(
  payload: EncryptedBackupPayload,
  includeClonedVoices: boolean,
): Promise<void> {
  const settingsState = useSettingsStore.getState?.();
  if (settingsState?.settings) {
    const incomingGlobal = (payload.preferences?.['globalViewSettings'] ?? {}) as Record<
      string,
      unknown
    >;
    settingsState.setSettings({
      ...settingsState.settings,
      globalViewSettings: {
        ...(settingsState.settings.globalViewSettings ?? {}),
        ...incomingGlobal,
        proofreadRules: payload.pronunciationRules,
      } as typeof settingsState.settings.globalViewSettings,
    });
  }

  const libraryState = useLibraryStore.getState?.();
  if (libraryState?.library && payload.books.length > 0) {
    const byHash = new Map<string, Record<string, unknown>>();
    for (const b of payload.books) {
      const hash = String(b['hash'] ?? '');
      if (hash) byHash.set(hash, b);
    }
    const updatedLibrary: Book[] = libraryState.library.map((book) => {
      const incoming = byHash.get(book.hash);
      if (!incoming) return book;
      return {
        ...book,
        ...(Array.isArray(incoming['progress'])
          ? { progress: incoming['progress'] as [number, number] }
          : {}),
        ...(incoming['readingStatus']
          ? { readingStatus: incoming['readingStatus'] as Book['readingStatus'] }
          : {}),
        ...(typeof incoming['updatedAt'] === 'number' ? { updatedAt: incoming['updatedAt'] } : {}),
      };
    });
    libraryState.setLibrary?.(updatedLibrary);
  }

  const bookDataState = useBookDataStore.getState?.();
  if (bookDataState?.booksData && payload.bookConfigs) {
    for (const [bookId, data] of Object.entries(bookDataState.booksData)) {
      const hash = data.book?.hash;
      if (!hash) continue;
      const incomingCfg = payload.bookConfigs[hash];
      if (!incomingCfg || !data.config) continue;
      const nextConfig: BookConfig = {
        ...data.config,
        ...(incomingCfg.progress ? { progress: incomingCfg.progress } : {}),
        ...(incomingCfg.location !== undefined ? { location: incomingCfg.location } : {}),
        ...(incomingCfg.xpointer !== undefined ? { xpointer: incomingCfg.xpointer } : {}),
        ...(incomingCfg.booknotes ? { booknotes: incomingCfg.booknotes } : {}),
        ...(incomingCfg.proofreadRules && data.config.viewSettings
          ? {
              viewSettings: {
                ...data.config.viewSettings,
                proofreadRules: incomingCfg.proofreadRules,
              },
            }
          : {}),
      };
      bookDataState.setConfig?.(bookId, nextConfig);
    }
  }

  if (includeClonedVoices && payload.personalVoices?.length) {
    for (const v of payload.personalVoices) {
      if (v.deletedAt || !v.excerptWavBase64) continue;
      const wav = base64ToWavBlob(v.excerptWavBase64);
      const voiceRecord: PersonalVoice = {
        id: v.id,
        name: v.name,
        createdAt: v.createdAt,
        source: wav,
        excerpt: wav,
        duration: v.duration ?? 0,
        start: 0,
        end: v.duration ?? 0,
        rms: 0.1,
        clippedFraction: 0,
      };
      await savePersonalVoice(voiceRecord).catch(() => {});
    }
  }

  void useProofreadStore.getState?.();
}

const PROVIDERS: Array<{ id: FreeSyncProviderKind; label: string }> = [
  { id: 'webdav', label: 'WebDAV' },
  { id: 'http', label: 'Self-Hosted HTTP' },
  { id: 'gdrive-byok', label: 'Google Drive (BYOK)' },
];

export const FreeSyncPanel: React.FC = () => {
  const _ = useTranslation();
  const [config, setConfig] = useState<FreeSyncConfig>(() => loadFreeSyncConfig());
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');

  const update = (patch: Partial<FreeSyncConfig>) => {
    setConfig((prev) => {
      const next = { ...prev, ...patch };
      saveFreeSyncConfig(next);
      return next;
    });
    setStatus('');
  };

  const handleTest = async () => {
    setBusy(true);
    setStatus('');
    try {
      const res = await testFreeSyncConnection(config);
      setStatus(res.message);
    } finally {
      setBusy(false);
    }
  };

  const handleSync = async () => {
    setBusy(true);
    setStatus('');
    try {
      const res = await runFreeSyncCycle({
        config,
        captureLocal: () => captureSyncPayload(config.includeClonedVoices),
        applyMerged: (payload) => applySyncPayload(payload, config.includeClonedVoices),
      });
      if (!res.ok) {
        setStatus(_('Sync failed: {{error}}', { error: res.error ?? 'Unknown error' }));
        return;
      }
      const summary = res.stats
        ? `Synced ${res.stats.booksMerged} books, ${res.stats.notesMerged} notes, ${res.stats.rulesMerged} rules` +
          (config.includeClonedVoices ? `, ${res.stats.voicesMerged} voices` : '')
        : 'Synced successfully';
      const nowIso = new Date().toISOString();
      update({ lastSyncedAt: nowIso, lastSyncSummary: summary });
      setStatus(summary);
    } finally {
      setBusy(false);
    }
  };

  return (
    <BoxedList
      title={_('Free Encrypted Sync (Zero Paid Cloud)')}
      innerClassName='p-3 space-y-3 text-xs'
    >
      <div className='flex flex-wrap gap-1.5'>
        {PROVIDERS.map((p) => (
          <button
            key={p.id}
            type='button'
            className={`btn btn-xs ${config.provider === p.id ? 'btn-contrast' : 'btn-ghost border border-base-content/20'}`}
            onClick={() => update({ provider: p.id })}
          >
            {p.label}
          </button>
        ))}
      </div>

      {config.provider !== 'gdrive-byok' && (
        <input
          type='url'
          className='input input-bordered input-xs h-9 w-full'
          placeholder={
            config.provider === 'webdav'
              ? 'https://cloud.example.com/remote.php/dav/files/user/'
              : 'http://100.x.y.z:8090/beta-sync/'
          }
          value={config.url}
          onChange={(e) => update({ url: e.target.value })}
        />
      )}

      {config.provider === 'webdav' && (
        <div className='grid grid-cols-1 gap-2 sm:grid-cols-2'>
          <input
            type='text'
            className='input input-bordered input-xs h-9 w-full'
            placeholder={_('Username')}
            value={config.username ?? ''}
            onChange={(e) => update({ username: e.target.value })}
          />
          <input
            type='password'
            className='input input-bordered input-xs h-9 w-full'
            placeholder={_('Password / App Password')}
            value={config.password ?? ''}
            onChange={(e) => update({ password: e.target.value })}
          />
        </div>
      )}

      {(config.provider === 'http' || config.provider === 'gdrive-byok') && (
        <input
          type='password'
          className='input input-bordered input-xs h-9 w-full'
          placeholder={
            config.provider === 'gdrive-byok'
              ? _('Google Drive OAuth access token (drive.appdata scope)')
              : _('Optional Bearer token')
          }
          value={config.bearerToken ?? ''}
          onChange={(e) => update({ bearerToken: e.target.value })}
        />
      )}

      <input
        type='password'
        className='input input-bordered input-xs h-9 w-full'
        placeholder={_('End-to-end encryption passphrase (min 6 chars)')}
        value={config.passphrase}
        onChange={(e) => update({ passphrase: e.target.value })}
      />

      <label className='flex cursor-pointer items-center gap-2'>
        <input
          type='checkbox'
          className='toggle toggle-xs'
          checked={config.includeClonedVoices}
          onChange={(e) => update({ includeClonedVoices: e.target.checked })}
        />
        <span>{_('Include cloned voice excerpts (<= 720 KB WAV, encrypted)')}</span>
      </label>

      <div className='flex flex-wrap gap-2'>
        <button
          type='button'
          className='btn btn-xs btn-outline min-h-9'
          disabled={busy}
          onClick={() => void handleTest()}
        >
          {_('Test Connection')}
        </button>
        <button
          type='button'
          className='btn btn-xs btn-contrast min-h-9'
          disabled={busy}
          onClick={() => void handleSync()}
        >
          {busy ? _('Syncing...') : _('Sync Now')}
        </button>
      </div>

      {(status || config.lastSyncSummary) && (
        <p role='status' className='text-base-content/75 text-xs'>
          {status ||
            `${config.lastSyncSummary} (${config.lastSyncedAt?.slice(0, 16).replace('T', ' ') ?? ''})`}
        </p>
      )}
    </BoxedList>
  );
};

export default FreeSyncPanel;
