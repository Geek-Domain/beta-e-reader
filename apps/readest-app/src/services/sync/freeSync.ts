import { getAIFetch } from '@/services/ai/utils/httpFetch';
import {
  createEncryptedBackup,
  decryptAndVerifyBackup,
  mergeSyncPayloads,
  restoreEncryptedBackupAtomically,
  type EncryptedBackupEnvelope,
  type EncryptedBackupPayload,
  type SyncMergeStats,
} from '@/services/encryptedBackup';
import { createWebDAVProvider } from '@/services/sync/providers/webdav/WebDAVProvider';

export type FreeSyncProviderKind = 'webdav' | 'http' | 'gdrive-byok';

export interface FreeSyncConfig {
  provider: FreeSyncProviderKind;
  url: string;
  username?: string;
  password?: string;
  bearerToken?: string;
  remoteFileName: string;
  passphrase: string;
  includeClonedVoices: boolean;
  lastSyncedAt?: string;
  lastSyncSummary?: string;
}

export const FREE_SYNC_DEFAULT_FILE = 'beta-e-reader-sync.enc.json';
const FREE_SYNC_STORAGE_KEY = 'beta-e-reader:free-sync-config:v1';
const DRIVE_FILES_URL = 'https://www.googleapis.com/drive/v3/files';
const DRIVE_UPLOAD_URL = 'https://www.googleapis.com/upload/drive/v3/files';

export const DEFAULT_FREE_SYNC_CONFIG: FreeSyncConfig = {
  provider: 'webdav',
  url: '',
  username: '',
  password: '',
  bearerToken: '',
  remoteFileName: FREE_SYNC_DEFAULT_FILE,
  passphrase: '',
  includeClonedVoices: false,
};

export function loadFreeSyncConfig(): FreeSyncConfig {
  if (typeof localStorage === 'undefined') return { ...DEFAULT_FREE_SYNC_CONFIG };
  try {
    const raw = localStorage.getItem(FREE_SYNC_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_FREE_SYNC_CONFIG };
    const parsed = JSON.parse(raw) as Partial<FreeSyncConfig>;
    return {
      ...DEFAULT_FREE_SYNC_CONFIG,
      ...parsed,
      remoteFileName: parsed.remoteFileName?.trim() || FREE_SYNC_DEFAULT_FILE,
    };
  } catch {
    return { ...DEFAULT_FREE_SYNC_CONFIG };
  }
}

export function saveFreeSyncConfig(config: FreeSyncConfig): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(FREE_SYNC_STORAGE_KEY, JSON.stringify(config));
  } catch {}
}

function buildAuthHeader(config: FreeSyncConfig): Record<string, string> {
  if (config.bearerToken?.trim()) {
    return { Authorization: `Bearer ${config.bearerToken.trim()}` };
  }
  if (config.username?.trim()) {
    const creds = `${config.username.trim()}:${config.password ?? ''}`;
    const b64 = typeof Buffer !== 'undefined' ? Buffer.from(creds).toString('base64') : btoa(creds);
    return { Authorization: `Basic ${b64}` };
  }
  return {};
}

function httpTargetUrl(config: FreeSyncConfig): string {
  const base = config.url.trim().replace(/\/+$/, '');
  const name = config.remoteFileName.trim() || FREE_SYNC_DEFAULT_FILE;
  if (base.endsWith(`/${name}`) || base.endsWith('.json')) return base;
  return `${base}/${encodeURIComponent(name)}`;
}

async function readRemoteBundle(config: FreeSyncConfig): Promise<string | null> {
  const fileName = config.remoteFileName.trim() || FREE_SYNC_DEFAULT_FILE;
  if (config.provider === 'webdav') {
    const provider = createWebDAVProvider({
      enabled: true,
      serverUrl: config.url.trim(),
      username: config.username?.trim() ?? '',
      password: config.password ?? '',
      rootPath: '/',
    });
    const text = await provider.readText(fileName);
    return text;
  }

  if (config.provider === 'http') {
    const res = await getAIFetch()(httpTargetUrl(config), {
      method: 'GET',
      headers: buildAuthHeader(config),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`HTTP sync GET failed (${res.status})`);
    return res.text();
  }

  // gdrive-byok: Google Drive v3 appDataFolder using user-supplied OAuth access token.
  const token = config.bearerToken?.trim();
  if (!token) throw new Error('Google Drive OAuth access token is required');
  const fileId = await findDriveAppDataFileId(fileName, token);
  if (!fileId) return null;
  const res = await getAIFetch()(`${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}?alt=media`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${token}` },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Google Drive download failed (${res.status})`);
  return res.text();
}

async function writeRemoteBundle(config: FreeSyncConfig, content: string): Promise<void> {
  const fileName = config.remoteFileName.trim() || FREE_SYNC_DEFAULT_FILE;
  if (config.provider === 'webdav') {
    const provider = createWebDAVProvider({
      enabled: true,
      serverUrl: config.url.trim(),
      username: config.username?.trim() ?? '',
      password: config.password ?? '',
      rootPath: '/',
    });
    await provider.writeText(fileName, content);
    return;
  }

  if (config.provider === 'http') {
    const res = await getAIFetch()(httpTargetUrl(config), {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        ...buildAuthHeader(config),
      },
      body: content,
    });
    if (!res.ok) throw new Error(`HTTP sync PUT failed (${res.status})`);
    return;
  }

  const token = config.bearerToken?.trim();
  if (!token) throw new Error('Google Drive OAuth access token is required');
  const existingId = await findDriveAppDataFileId(fileName, token);
  const boundary = 'beta-e-reader-sync-boundary';
  const metadata = existingId ? { name: fileName } : { name: fileName, parents: ['appDataFolder'] };
  const multipartBody =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json\r\n\r\n` +
    `${content}\r\n` +
    `--${boundary}--`;
  const url = existingId
    ? `${DRIVE_UPLOAD_URL}/${encodeURIComponent(existingId)}?uploadType=multipart`
    : `${DRIVE_UPLOAD_URL}?uploadType=multipart`;
  const res = await getAIFetch()(url, {
    method: existingId ? 'PATCH' : 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': `multipart/related; boundary=${boundary}`,
    },
    body: multipartBody,
  });
  if (!res.ok) throw new Error(`Google Drive upload failed (${res.status})`);
}

async function findDriveAppDataFileId(fileName: string, token: string): Promise<string | null> {
  const escaped = fileName.replace(/'/g, "\\'");
  const q = encodeURIComponent(`name='${escaped}' and trashed=false`);
  const res = await getAIFetch()(
    `${DRIVE_FILES_URL}?spaces=appDataFolder&fields=files(id,name)&q=${q}`,
    {
      method: 'GET',
      headers: { Authorization: `Bearer ${token}` },
    },
  );
  if (!res.ok) throw new Error(`Google Drive lookup failed (${res.status})`);
  const data = (await res.json()) as { files?: Array<{ id?: string; name?: string }> };
  return data.files?.[0]?.id ?? null;
}

export async function testFreeSyncConnection(config: FreeSyncConfig): Promise<{
  ok: boolean;
  message: string;
}> {
  try {
    if (config.provider === 'gdrive-byok') {
      const token = config.bearerToken?.trim();
      if (!token) return { ok: false, message: 'Enter a Google Drive OAuth access token.' };
      const id = await findDriveAppDataFileId(config.remoteFileName, token);
      return {
        ok: true,
        message: id
          ? 'Connected to Google Drive appDataFolder (sync bundle found).'
          : 'Connected to Google Drive appDataFolder (ready for first sync).',
      };
    }
    if (!config.url.trim()) {
      return { ok: false, message: 'Enter a server URL first.' };
    }
    const existing = await readRemoteBundle(config);
    return {
      ok: true,
      message: existing
        ? 'Connected (existing encrypted sync bundle found).'
        : 'Connected (ready for first sync).',
    };
  } catch (err) {
    return {
      ok: false,
      message: err instanceof Error ? err.message : 'Connection failed.',
    };
  }
}

export interface FreeSyncCycleResult {
  ok: boolean;
  error?: string;
  stats?: SyncMergeStats;
  uploaded?: boolean;
  firstSync?: boolean;
}

export async function runFreeSyncCycle(opts: {
  config: FreeSyncConfig;
  captureLocal: () => Promise<EncryptedBackupPayload> | EncryptedBackupPayload;
  applyMerged: (payload: EncryptedBackupPayload) => Promise<void> | void;
}): Promise<FreeSyncCycleResult> {
  const { config, captureLocal, applyMerged } = opts;
  if (!config.passphrase || config.passphrase.length < 6) {
    return { ok: false, error: 'Sync passphrase must be at least 6 characters.' };
  }

  let rawRemote: string | null;
  try {
    rawRemote = await readRemoteBundle(config);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed reading remote bundle',
    };
  }

  const localPayload = await captureLocal();
  if (!rawRemote) {
    const envelope: EncryptedBackupEnvelope = await createEncryptedBackup(
      localPayload,
      config.passphrase,
    );
    await writeRemoteBundle(config, JSON.stringify(envelope));
    return {
      ok: true,
      firstSync: true,
      uploaded: true,
      stats: {
        booksMerged: localPayload.books.length,
        notesMerged: localPayload.notes.length,
        rulesMerged: localPayload.pronunciationRules.length,
        voicesMerged: localPayload.personalVoices?.length ?? 0,
      },
    };
  }

  // Fail closed on wrong passphrase or corrupt remote archive — never overwrite remote!
  let remotePayload: EncryptedBackupPayload;
  try {
    remotePayload = await decryptAndVerifyBackup(rawRemote, config.passphrase);
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'BACKUP_DECRYPT_FAILED',
    };
  }

  const { merged, stats } = mergeSyncPayloads(localPayload, remotePayload);
  const mergedEnvelope = await createEncryptedBackup(merged, config.passphrase);

  const restoreRes = await restoreEncryptedBackupAtomically({
    rawEnvelope: mergedEnvelope,
    password: config.passphrase,
    captureSnapshot: captureLocal,
    applyPayload: applyMerged,
  });
  if (!restoreRes.ok) {
    return { ok: false, error: restoreRes.error ?? 'Failed to apply merged sync payload' };
  }

  await writeRemoteBundle(config, JSON.stringify(mergedEnvelope));
  return { ok: true, stats, uploaded: true, firstSync: false };
}
