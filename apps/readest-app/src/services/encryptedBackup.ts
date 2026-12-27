import type { BookNote, ProofreadRule } from '@/types/book';
import { mergeNotes } from '@/services/sync/file/merge';
import { mergeProofreadRules } from '@/utils/proofread';

export interface SyncedBookConfig {
  progress?: [number, number];
  location?: string;
  xpointer?: string;
  updatedAt?: number;
  booknotes?: BookNote[];
  proofreadRules?: ProofreadRule[];
}

export interface SyncedPersonalVoice {
  id: string;
  name: string;
  createdAt: number;
  updatedAt?: number;
  deletedAt?: number | null;
  excerptWavBase64?: string;
  duration?: number;
}

export interface EncryptedBackupPayload {
  schemaVersion: 1 | 2;
  createdAt: string;
  books: Array<Record<string, unknown>>;
  notes: Array<Record<string, unknown>>;
  preferences: Record<string, unknown>;
  progress: Array<Record<string, unknown>>;
  pronunciationRules: ProofreadRule[];
  bookConfigs?: Record<string, SyncedBookConfig>;
  personalVoices?: SyncedPersonalVoice[];
}

export interface SyncMergeStats {
  booksMerged: number;
  notesMerged: number;
  rulesMerged: number;
  voicesMerged: number;
}

export interface EncryptedBackupEnvelope {
  format: 'beta-e-reader-encrypted-backup';
  version: 1;
  kdf: 'PBKDF2-SHA256';
  iterations: number;
  cipher: 'AES-GCM';
  saltB64: string;
  ivB64: string;
  sha256Hex: string;
  ciphertextB64: string;
}

export interface RestoreResult {
  ok: boolean;
  error?: string;
  restored?: EncryptedBackupPayload;
  rolledBack?: boolean;
}

const PBKDF2_ITERATIONS = 210_000;

function toBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(data: Uint8Array): Promise<string> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
  return toHex(new Uint8Array(digest));
}

async function deriveAesKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, [
    'deriveKey',
  ]);
  const saltCopy = new Uint8Array(salt.byteLength);
  saltCopy.set(salt);
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltCopy.buffer,
      iterations: PBKDF2_ITERATIONS,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

export async function createEncryptedBackup(
  payload: EncryptedBackupPayload,
  password: string,
): Promise<EncryptedBackupEnvelope> {
  if (!password || password.length < 6) {
    throw new Error('BACKUP_PASSWORD_TOO_SHORT');
  }
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const digest = await sha256Hex(encoded);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveAesKey(password, salt);

  const encryptedBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: iv.buffer },
    key,
    encoded.buffer,
  );

  return {
    format: 'beta-e-reader-encrypted-backup',
    version: 1,
    kdf: 'PBKDF2-SHA256',
    iterations: PBKDF2_ITERATIONS,
    cipher: 'AES-GCM',
    saltB64: toBase64(salt),
    ivB64: toBase64(iv),
    sha256Hex: digest,
    ciphertextB64: toBase64(new Uint8Array(encryptedBuffer)),
  };
}

export async function decryptAndVerifyBackup(
  rawEnvelope: string | EncryptedBackupEnvelope,
  password: string,
): Promise<EncryptedBackupPayload> {
  if (!password) {
    throw new Error('BACKUP_PASSWORD_REQUIRED');
  }
  let env: EncryptedBackupEnvelope;
  try {
    env =
      typeof rawEnvelope === 'string'
        ? (JSON.parse(rawEnvelope) as EncryptedBackupEnvelope)
        : rawEnvelope;
  } catch {
    throw new Error('BACKUP_CORRUPT_FORMAT');
  }

  if (
    !env ||
    env.format !== 'beta-e-reader-encrypted-backup' ||
    env.version !== 1 ||
    env.cipher !== 'AES-GCM' ||
    typeof env.saltB64 !== 'string' ||
    typeof env.ivB64 !== 'string' ||
    typeof env.ciphertextB64 !== 'string' ||
    typeof env.sha256Hex !== 'string'
  ) {
    throw new Error('BACKUP_INVALID_ENVELOPE');
  }

  const salt = fromBase64(env.saltB64);
  const iv = fromBase64(env.ivB64);
  const ciphertext = fromBase64(env.ciphertextB64);
  if (salt.length < 8 || iv.length !== 12 || ciphertext.length < 16) {
    throw new Error('BACKUP_CORRUPT_ARCHIVE');
  }

  let plaintextBuffer: ArrayBuffer;
  try {
    const key = await deriveAesKey(password, salt);
    const ivCopy = new Uint8Array(iv.byteLength);
    ivCopy.set(iv);
    const cipherCopy = new Uint8Array(ciphertext.byteLength);
    cipherCopy.set(ciphertext);
    plaintextBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: ivCopy.buffer },
      key,
      cipherCopy.buffer,
    );
  } catch {
    throw new Error('BACKUP_WRONG_PASSWORD_OR_CORRUPT');
  }

  const plainBytes = new Uint8Array(plaintextBuffer);
  const actualDigest = await sha256Hex(plainBytes);
  if (actualDigest !== env.sha256Hex) {
    throw new Error('BACKUP_INTEGRITY_MISMATCH');
  }

  let parsed: EncryptedBackupPayload;
  try {
    parsed = JSON.parse(new TextDecoder().decode(plainBytes)) as EncryptedBackupPayload;
  } catch {
    throw new Error('BACKUP_CORRUPT_PAYLOAD');
  }

  if (
    (parsed.schemaVersion !== 1 && parsed.schemaVersion !== 2) ||
    !Array.isArray(parsed.books) ||
    !Array.isArray(parsed.notes) ||
    !Array.isArray(parsed.progress) ||
    !Array.isArray(parsed.pronunciationRules) ||
    typeof parsed.preferences !== 'object'
  ) {
    throw new Error('BACKUP_INVALID_SCHEMA');
  }

  return parsed;
}

const getTime = (value: unknown): number => {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string') {
    const t = Date.parse(value);
    if (Number.isFinite(t)) return t;
  }
  return 0;
};

export function mergeSyncPayloads(
  local: EncryptedBackupPayload,
  remote: EncryptedBackupPayload,
): { merged: EncryptedBackupPayload; stats: SyncMergeStats } {
  // 1. Merge books (LWW by updatedAt per hash, preserving tombstones).
  const bookMap = new Map<string, Record<string, unknown>>();
  for (const b of local.books) {
    const hash = String(b['hash'] ?? '');
    if (hash) bookMap.set(hash, b);
  }
  for (const b of remote.books) {
    const hash = String(b['hash'] ?? '');
    if (!hash) continue;
    const prev = bookMap.get(hash);
    if (!prev) {
      bookMap.set(hash, b);
      continue;
    }
    const prevTs = Math.max(getTime(prev['updatedAt']), getTime(prev['deletedAt']));
    const nextTs = Math.max(getTime(b['updatedAt']), getTime(b['deletedAt']));
    bookMap.set(hash, nextTs >= prevTs ? { ...prev, ...b } : { ...b, ...prev });
  }

  // 2. Merge per-book configs (LWW scalars + CRDT union booknotes & proofreadRules).
  const mergedConfigs: Record<string, SyncedBookConfig> = {};
  const allHashes = new Set<string>([
    ...Object.keys(local.bookConfigs ?? {}),
    ...Object.keys(remote.bookConfigs ?? {}),
  ]);
  let totalNotes = 0;
  for (const hash of allHashes) {
    const l = local.bookConfigs?.[hash];
    const r = remote.bookConfigs?.[hash];
    if (l && !r) {
      mergedConfigs[hash] = l;
      totalNotes += l.booknotes?.length ?? 0;
      continue;
    }
    if (!l && r) {
      mergedConfigs[hash] = r;
      totalNotes += r.booknotes?.length ?? 0;
      continue;
    }
    if (!l || !r) continue;
    const winner = getTime(r.updatedAt) >= getTime(l.updatedAt) ? r : l;
    const mergedBooknotes = mergeNotes(l.booknotes ?? [], r.booknotes ?? []);
    const mergedBookRules = mergeProofreadRules(l.proofreadRules ?? [], r.proofreadRules ?? []);
    totalNotes += mergedBooknotes.length;
    mergedConfigs[hash] = {
      ...winner,
      booknotes: mergedBooknotes,
      proofreadRules: mergedBookRules,
      updatedAt: Math.max(getTime(l.updatedAt), getTime(r.updatedAt)),
    };
  }

  // 3. Merge flat notes array for v1/v2 compatibility.
  const noteMap = new Map<string, Record<string, unknown>>();
  for (const n of [...local.notes, ...remote.notes]) {
    const id = String(n['id'] ?? `${n['bookHash'] ?? ''}:${n['cfi'] ?? ''}`);
    if (!id) continue;
    const prev = noteMap.get(id);
    if (!prev) {
      noteMap.set(id, n);
      continue;
    }
    const prevTs = Math.max(getTime(prev['updatedAt']), getTime(prev['deletedAt']));
    const nextTs = Math.max(getTime(n['updatedAt']), getTime(n['deletedAt']));
    noteMap.set(id, nextTs >= prevTs ? n : prev);
  }
  const mergedNotesList = Array.from(noteMap.values());
  if (totalNotes === 0) totalNotes = mergedNotesList.length;

  // 4. Merge progress list (LWW by updatedAt, or higher fraction/current).
  const progressMap = new Map<string, Record<string, unknown>>();
  for (const p of [...local.progress, ...remote.progress]) {
    const hash = String(p['hash'] ?? '');
    if (!hash) continue;
    const prev = progressMap.get(hash);
    if (!prev) {
      progressMap.set(hash, p);
      continue;
    }
    const prevTs = getTime(prev['updatedAt']);
    const nextTs = getTime(p['updatedAt']);
    if (nextTs !== prevTs) {
      progressMap.set(hash, nextTs > prevTs ? p : prev);
    } else {
      const prevArr = Array.isArray(prev['progress']) ? (prev['progress'] as number[]) : [0, 1];
      const nextArr = Array.isArray(p['progress']) ? (p['progress'] as number[]) : [0, 1];
      const prevFrac = prevArr[1] ? prevArr[0]! / prevArr[1]! : 0;
      const nextFrac = nextArr[1] ? nextArr[0]! / nextArr[1]! : 0;
      progressMap.set(hash, nextFrac >= prevFrac ? p : prev);
    }
  }

  // 5. Merge global pronunciation rules (union + tombstone LWW).
  const mergedRules = mergeProofreadRules(local.pronunciationRules, remote.pronunciationRules);

  // 6. Merge opt-in cloned voice profiles (bounded excerpt WAV only).
  const voiceMap = new Map<string, SyncedPersonalVoice>();
  for (const v of [...(local.personalVoices ?? []), ...(remote.personalVoices ?? [])]) {
    if (!v?.id) continue;
    const prev = voiceMap.get(v.id);
    if (!prev) {
      voiceMap.set(v.id, v);
      continue;
    }
    const prevTs = Math.max(getTime(prev.updatedAt ?? prev.createdAt), getTime(prev.deletedAt));
    const nextTs = Math.max(getTime(v.updatedAt ?? v.createdAt), getTime(v.deletedAt));
    voiceMap.set(v.id, nextTs >= prevTs ? v : prev);
  }
  const mergedVoices = Array.from(voiceMap.values());

  const merged: EncryptedBackupPayload = {
    schemaVersion: 2,
    createdAt: new Date().toISOString(),
    books: Array.from(bookMap.values()),
    notes: mergedNotesList,
    preferences: {
      ...(remote.preferences ?? {}),
      ...(local.preferences ?? {}),
    },
    progress: Array.from(progressMap.values()),
    pronunciationRules: mergedRules,
    ...(Object.keys(mergedConfigs).length > 0 ? { bookConfigs: mergedConfigs } : {}),
    ...(mergedVoices.length > 0 ? { personalVoices: mergedVoices } : {}),
  };

  return {
    merged,
    stats: {
      booksMerged: merged.books.length,
      notesMerged: totalNotes,
      rulesMerged: mergedRules.length,
      voicesMerged: mergedVoices.length,
    },
  };
}

export async function restoreEncryptedBackupAtomically(opts: {
  rawEnvelope: string | EncryptedBackupEnvelope;
  password: string;
  captureSnapshot: () => Promise<EncryptedBackupPayload> | EncryptedBackupPayload;
  applyPayload: (payload: EncryptedBackupPayload) => Promise<void> | void;
}): Promise<RestoreResult> {
  let verified: EncryptedBackupPayload;
  try {
    verified = await decryptAndVerifyBackup(opts.rawEnvelope, opts.password);
  } catch (error) {
    return {
      ok: false,
      rolledBack: false,
      error: error instanceof Error ? error.message : 'BACKUP_DECRYPT_FAILED',
    };
  }

  const previousSnapshot = await opts.captureSnapshot();
  try {
    await opts.applyPayload(verified);
    return { ok: true, restored: verified };
  } catch (error) {
    try {
      await opts.applyPayload(previousSnapshot);
    } catch {
      // Best-effort rollback already invoked.
    }
    return {
      ok: false,
      rolledBack: true,
      error: error instanceof Error ? error.message : 'BACKUP_APPLY_FAILED',
    };
  }
}
