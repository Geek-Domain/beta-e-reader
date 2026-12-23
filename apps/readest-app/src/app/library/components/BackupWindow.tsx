import React, { useEffect, useState } from 'react';
import {
  RiCheckboxCircleFill,
  RiErrorWarningFill,
  RiLoader2Line,
  RiUploadCloud2Line,
  RiDownloadCloud2Line,
} from 'react-icons/ri';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useFileSelector } from '@/hooks/useFileSelector';
import { useScreenWakeLock } from '@/hooks/useScreenWakeLock';
import { restoreFromBackupZip, saveBackupFile } from '@/services/backupService';
import {
  createEncryptedBackup,
  restoreEncryptedBackupAtomically,
  type EncryptedBackupPayload,
} from '@/services/encryptedBackup';
import { useLibraryStore } from '@/store/libraryStore';
import { useProofreadStore } from '@/store/proofreadStore';
import { useSettingsStore } from '@/store/settingsStore';
import Dialog from '@/components/Dialog';

export const setBackupDialogVisible = (visible: boolean) => {
  const dialog = document.getElementById('backup_window');
  if (dialog) {
    const event = new CustomEvent('setDialogVisibility', {
      detail: { visible },
    });
    dialog.dispatchEvent(event);
  }
};

type BackupStatus = 'idle' | 'backing-up' | 'restoring' | 'completed' | 'error';

interface BackupProgress {
  current: number;
  total: number;
  currentFile?: string;
}

interface BackupResult {
  type: 'backup' | 'restore';
  booksAdded?: number;
  booksUpdated?: number;
  settingsRestored?: boolean;
}

interface BackupWindowProps {
  onPullLibrary: (fullRefresh?: boolean, verbose?: boolean) => void;
}

export const BackupWindow: React.FC<BackupWindowProps> = ({ onPullLibrary }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { setLibrary } = useLibraryStore();
  const { selectFiles } = useFileSelector(appService, _);
  const [isOpen, setIsOpen] = useState(false);
  const [status, setStatus] = useState<BackupStatus>('idle');
  const [progress, setProgress] = useState<BackupProgress>({ current: 0, total: 0 });
  const [errorMessage, setErrorMessage] = useState('');
  const [result, setResult] = useState<BackupResult | null>(null);
  const [includeCredentials, setIncludeCredentials] = useState(false);
  const [recoveryPassword, setRecoveryPassword] = useState('');
  const [recoveryMessage, setRecoveryMessage] = useState('');

  const isProcessing = status === 'backing-up' || status === 'restoring';
  // Keep the screen on while a backup or restore runs, otherwise Android
  // suspends the app with it and the job stalls (#6291).
  useScreenWakeLock(isProcessing, appService?.hasWindow, appService?.isIOSApp);

  const resetState = () => {
    setStatus('idle');
    setProgress({ current: 0, total: 0 });
    setErrorMessage('');
    setResult(null);
    setIncludeCredentials(false);
  };

  useEffect(() => {
    const handleCustomEvent = (event: CustomEvent) => {
      setIsOpen(event.detail.visible);
      if (event.detail.visible) {
        resetState();
      }
    };

    const el = document.getElementById('backup_window');
    if (el) {
      el.addEventListener('setDialogVisibility', handleCustomEvent as EventListener);
    }

    return () => {
      if (el) {
        el.removeEventListener('setDialogVisibility', handleCustomEvent as EventListener);
      }
    };
  }, []);

  const handleBackup = async () => {
    if (!appService) return;

    setStatus('backing-up');
    setErrorMessage('');
    setProgress({ current: 0, total: 0 });

    try {
      const timestamp = new Date().toISOString().slice(0, 10);
      const filename = `readest-backup-${timestamp}.zip`;
      const saved = await saveBackupFile(
        appService,
        filename,
        { includeCredentials },
        (current, total, currentFile) => {
          setProgress({ current, total, currentFile });
        },
      );
      if (saved) {
        setResult({ type: 'backup' });
        setStatus('completed');
      } else {
        setStatus('idle');
      }
    } catch (error) {
      console.error('Backup failed:', error);
      setErrorMessage(_('Backup failed: {{error}}', { error: String(error) }));
      setStatus('error');
    }
  };

  const handleRestore = async () => {
    if (!appService) return;

    try {
      const result = await selectFiles({
        type: 'generic',
        accept: '.zip',
        extensions: ['zip'],
        dialogTitle: _('Select Backup'),
      });
      if (!result.files.length) return;

      setStatus('restoring');
      setErrorMessage('');
      setProgress({ current: 0, total: 0 });

      const zipFile = result.files[0]?.file
        ? result.files[0].file
        : await appService.openFile(result.files[0]!.path!, 'None');

      const { booksAdded, booksUpdated, settingsRestored } = await restoreFromBackupZip(
        appService,
        zipFile,
        (current, total, currentFile) => {
          setProgress({ current, total, currentFile });
        },
        result.files[0]?.path,
      );

      const newLibrary = await appService.loadLibraryBooks();
      const booksCount = newLibrary.reduce((sum, book) => sum + (book.deletedAt ? 0 : 1), 0);
      setLibrary(newLibrary);
      setResult({
        type: 'restore',
        booksAdded: Math.min(booksAdded, booksCount),
        booksUpdated: Math.min(booksUpdated, booksCount),
        settingsRestored,
      });
      setStatus('completed');
      onPullLibrary(true);
    } catch (error) {
      console.error('Restore failed:', error);
      setErrorMessage(_('Restore failed: {{error}}', { error: String(error) }));
      setStatus('error');
    }
  };

  const captureRecoverySnapshot = (): EncryptedBackupPayload => {
    const libraryState = useLibraryStore.getState?.();
    const settingsState = useSettingsStore.getState?.();
    const globalRules = useProofreadStore.getState?.()?.getGlobalRules?.() ?? [];
    const books = (libraryState?.library ?? []).map((b) => ({
      hash: b.hash,
      title: b.title,
      author: b.author,
      groupId: b.groupId,
      groupName: b.groupName,
      progress: b.progress,
      readingStatus: b.readingStatus,
    }));
    const progress = (libraryState?.library ?? [])
      .filter((b) => Array.isArray(b.progress))
      .map((b) => ({ hash: b.hash, progress: b.progress }));
    return {
      schemaVersion: 1,
      createdAt: new Date().toISOString(),
      books,
      notes: [],
      preferences: {
        globalViewSettings: settingsState?.settings?.globalViewSettings ?? {},
      },
      progress,
      pronunciationRules: globalRules.filter((r) => r.onlyForTTS),
    };
  };

  const handleEncryptedBackup = async () => {
    if (!appService) return;
    if (recoveryPassword.length < 6) {
      setRecoveryMessage(_('Enter a passphrase of at least 6 characters for encrypted recovery.'));
      return;
    }
    setRecoveryMessage('');
    try {
      const envelope = await createEncryptedBackup(captureRecoverySnapshot(), recoveryPassword);
      const timestamp = new Date().toISOString().slice(0, 10);
      const saved = await appService.saveFile(
        `beta-encrypted-recovery-${timestamp}.json`,
        JSON.stringify(envelope, null, 2),
        { mimeType: 'application/json' },
      );
      setRecoveryMessage(
        saved
          ? _('Encrypted recovery archive exported (AES-256-GCM).')
          : _('Encrypted recovery export cancelled.'),
      );
    } catch {
      setRecoveryMessage(_('Could not export encrypted recovery archive.'));
    }
  };

  const handleEncryptedRestore = async () => {
    if (!appService) return;
    if (!recoveryPassword) {
      setRecoveryMessage(_('Enter the recovery passphrase before restoring.'));
      return;
    }
    try {
      const pick = await selectFiles({
        type: 'generic',
        accept: '.json',
        extensions: ['json'],
        dialogTitle: _('Select Encrypted Recovery Archive'),
      });
      if (!pick.files.length) return;
      const picked = pick.files[0]!;
      const fileObj = picked.file ?? (await appService.openFile(picked.path!, 'None'));
      const rawText = await fileObj.text();
      const res = await restoreEncryptedBackupAtomically({
        rawEnvelope: rawText,
        password: recoveryPassword,
        captureSnapshot: captureRecoverySnapshot,
        applyPayload: async (payload) => {
          const settingsState = useSettingsStore.getState?.();
          if (settingsState?.settings && payload.preferences?.['globalViewSettings']) {
            const nextGlobal = {
              ...(settingsState.settings.globalViewSettings ?? {}),
              ...(payload.preferences['globalViewSettings'] as Record<string, unknown>),
              proofreadRules: payload.pronunciationRules,
            };
            settingsState.setSettings({
              ...settingsState.settings,
              globalViewSettings: nextGlobal as typeof settingsState.settings.globalViewSettings,
            });
          }
        },
      });
      if (!res.ok) {
        setRecoveryMessage(
          res.rolledBack
            ? _('Restore failed and rolled back safely. Existing data stayed intact.')
            : _('Could not verify recovery passphrase or archive integrity.'),
        );
        return;
      }
      setRecoveryMessage(_('Encrypted recovery verified and restored cleanly.'));
    } catch {
      setRecoveryMessage(_('Could not read selected recovery archive.'));
    }
  };

  const handleClose = () => {
    if (status === 'backing-up' || status === 'restoring') {
      return;
    }
    setIsOpen(false);
    resetState();
  };

  const progressPercentage =
    progress.total > 0 ? Math.round((progress.current / progress.total) * 100) : 0;

  return (
    <Dialog
      id='backup_window'
      isOpen={isOpen}
      title={_('Backup & Restore')}
      onClose={handleClose}
      snapHeight={appService?.isMobile ? 0.45 : undefined}
      dismissible={!isProcessing}
      boxClassName='sm:w-[520px]! sm:max-w-(--breakpoint-sm)! sm:h-auto'
    >
      {isOpen && (
        <div className='backup-content flex flex-col gap-6 px-6 py-4'>
          {/* Action Buttons */}
          {status === 'idle' && (
            <div className='space-y-3'>
              <p className='text-base-content/70 text-sm'>
                {_(
                  'Create a backup of your library and settings or restore from a previous backup. Restoring will merge with your current library.',
                )}
              </p>

              <label className='flex cursor-pointer items-start gap-2'>
                <input
                  type='checkbox'
                  checked={includeCredentials}
                  onChange={(e) => setIncludeCredentials(e.target.checked)}
                  className='checkbox checkbox-sm mt-0.5 shrink-0'
                />
                <span className='text-base-content/70 text-sm'>
                  {_(
                    'Include account credentials (sync tokens, passwords). The backup file is not encrypted.',
                  )}
                </span>
              </label>

              <button className='btn btn-outline w-full gap-2' onClick={handleBackup}>
                <RiUploadCloud2Line className='h-5 w-5' />
                {_('Backup Library')}
              </button>

              <button className='btn btn-outline w-full gap-2' onClick={handleRestore}>
                <RiDownloadCloud2Line className='h-5 w-5' />
                {_('Restore Library')}
              </button>

              <div className='border-base-300 space-y-2 border-t pt-3'>
                <p className='text-xs font-semibold'>
                  {_('Opt-in Encrypted Recovery (AES-256-GCM)')}
                </p>
                <p className='text-base-content/65 text-xs'>
                  {_(
                    'Encrypts metadata, notes, preferences, progress, and pronunciation rules. Passphrases are never stored or recoverable if lost.',
                  )}
                </p>
                <input
                  type='password'
                  aria-label={_('Recovery passphrase')}
                  placeholder={_('Recovery passphrase (min 6 chars)')}
                  className='input input-bordered input-sm min-h-11 w-full'
                  value={recoveryPassword}
                  onChange={(e) => setRecoveryPassword(e.target.value)}
                />
                <div className='flex flex-wrap gap-2'>
                  <button
                    type='button'
                    className='btn btn-sm btn-primary min-h-11 flex-1'
                    onClick={handleEncryptedBackup}
                  >
                    {_('Export Encrypted Recovery')}
                  </button>
                  <button
                    type='button'
                    className='btn btn-sm btn-outline min-h-11 flex-1'
                    onClick={handleEncryptedRestore}
                  >
                    {_('Restore Encrypted')}
                  </button>
                </div>
                {recoveryMessage && (
                  <p role='status' className='text-base-content/80 text-xs'>
                    {recoveryMessage}
                  </p>
                )}
              </div>
            </div>
          )}

          {/* Progress */}
          {isProcessing && (
            <div className='space-y-3'>
              <div className='flex items-center gap-2'>
                <RiLoader2Line className='text-primary h-4 w-4 animate-spin' />
                <span className='text-base-content text-sm font-medium'>
                  {status === 'backing-up' ? _('Creating backup...') : _('Restoring library...')}
                </span>
                <span className='text-base-content/70 text-sm'>{progressPercentage}%</span>
              </div>

              <div className='bg-base-200 h-2 w-full rounded-full'>
                <div
                  className='bg-primary h-2 rounded-full transition-all duration-300'
                  style={{ width: `${progressPercentage}%` }}
                />
              </div>

              {progress.currentFile && (
                <p
                  className='text-base-content/60 overflow-hidden font-mono text-xs'
                  style={{
                    direction: 'rtl',
                    textAlign: 'left',
                    whiteSpace: 'nowrap',
                    textOverflow: 'ellipsis',
                  }}
                >
                  {progress.currentFile}
                </p>
              )}

              <p className='text-base-content/60 text-xs'>
                {_('{{current}} of {{total}} items', {
                  current: progress.current.toLocaleString(),
                  total: progress.total.toLocaleString(),
                })}
              </p>
            </div>
          )}

          {/* Success State */}
          {status === 'completed' && result && (
            <div className='space-y-3'>
              <div className='text-success flex items-center gap-2'>
                <RiCheckboxCircleFill className='h-5 w-5' />
                <span className='font-medium'>
                  {result.type === 'backup'
                    ? _('Backup completed successfully!')
                    : _('Restore completed successfully!')}
                </span>
              </div>
              <div className='bg-success/10 border-success/20 rounded-lg border p-3'>
                <p className='text-success/80 text-sm'>
                  {result.type === 'backup'
                    ? _('Your library and settings have been saved to the selected location.')
                    : _('{{added}} books added, {{updated}} books updated.', {
                        added: result.booksAdded ?? 0,
                        updated: result.booksUpdated ?? 0,
                      }) + (result.settingsRestored ? ' ' + _('Settings have been restored.') : '')}
                </p>
              </div>
            </div>
          )}

          {/* Error State */}
          {status === 'error' && errorMessage && (
            <div className='space-y-2'>
              <div className='text-error flex items-center gap-2'>
                <RiErrorWarningFill className='h-5 w-5' />
                <span className='font-medium'>{_('Operation failed')}</span>
              </div>
              <div className='bg-error/10 border-error/20 rounded-lg border p-3'>
                <p className='text-error/80 break-all text-sm'>{errorMessage}</p>
              </div>
            </div>
          )}

          {/* Footer Buttons */}
          <div className='flex gap-3 pt-2'>
            {status === 'completed' || status === 'error' ? (
              <>
                <button className='btn btn-outline flex-1' onClick={handleClose}>
                  {_('Close')}
                </button>
                {status === 'error' && (
                  <button className='btn btn-primary flex-1' onClick={resetState}>
                    {_('Try Again')}
                  </button>
                )}
              </>
            ) : (
              !isProcessing && (
                <button className='btn btn-outline flex-1' onClick={handleClose}>
                  {_('Cancel')}
                </button>
              )
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
};
