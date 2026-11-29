import { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { db } from '../db/db';
import { useLanguage, type TranslationKey } from '../i18n';
import { refreshVerification, sendVerification } from '../firebase/auth';
import {
  getCloudLibrary, importArchive, normalizeEmail, watchOwnedLibraries, watchShares, type CloudLibrary,
} from '../firebase/cloudLibrary';
import { createCloudWorkspace, type SyncStatus, type CloudSession, type WorkspaceLibrary } from '../firebase/cloudWorkspace';
import { getImportDeviceId, readLibraryArchive } from '../firebase/libraryArchive';

const deviceKey = 'knihovnik_cloud_import_device';
const control = 'rounded-lg border border-slate-300 bg-white px-3 py-2 disabled:opacity-50';
const button = 'rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-on-accent disabled:opacity-50';

async function getDeviceId() {
  let legacy: string | null = null;
  try { legacy = localStorage.getItem(deviceKey); } catch { /* Use IndexedDB. */ }
  const id = await getImportDeviceId(db, legacy);
  try { localStorage.setItem(deviceKey, id); } catch { /* IndexedDB already has the ID. */ }
  return id;
}

interface CloudLibraryPanelProps {
  user: User;
  onSessionChange: (session: CloudSession | null) => void;
  onSyncStatus: (status: SyncStatus) => void;
  setSignOutGuard: (guard: (silent?: boolean) => boolean) => void;
}

export function CloudLibraryPanel({ user, onSessionChange, onSyncStatus, setSignOutGuard }: CloudLibraryPanelProps) {
  const { t } = useLanguage();
  const [owned, setOwned] = useState<CloudLibrary[]>();
  const [shared, setShared] = useState<WorkspaceLibrary[]>([]);
  const [verified, setVerified] = useState(user.emailVerified);
  const [source, setSource] = useState<'auto' | 'account' | 'local'>('auto');
  const [sync, setSync] = useState<SyncStatus>('ready');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<TranslationKey>();
  const sessionRef = useRef<ReturnType<typeof createCloudWorkspace>>(null);
  const choices = useMemo(() => [
    ...(owned?.map((library) => ({ library, role: 'owner' as const })) ?? []),
    ...shared,
  ], [owned, shared]);
  const showCloud = source === 'account' || (source === 'auto' && choices.length > 0);
  const ownEmail = normalizeEmail(user.email ?? '');
  const error = () => setMessage('cloudUnavailable');

  useEffect(() => watchOwnedLibraries(user.uid, setOwned, () => setMessage('cloudUnavailable')), [user.uid]);

  useEffect(() => {
    if (!verified || !ownEmail) return;
    let version = 0;
    const stop = watchShares(ownEmail, (shares) => {
      const request = ++version;
      // Drop revocations and role changes immediately, before fetching names for new invitations.
      setShared((previous) => previous.flatMap((item) => {
        const invitation = shares.find((share) => share.id === item.library.id);
        return invitation ? [{ ...item, role: invitation.role }] : [];
      }));
      void Promise.allSettled(shares.map(async ({ id, role }) => ({ library: await getCloudLibrary(id), role })))
        .then((results) => {
          if (version !== request) return;
          setShared(results.flatMap((result) => result.status === 'fulfilled' && !result.value.library.deleted
            ? [result.value] : []));
        });
    }, () => {
      setShared([]);
      setMessage('cloudUnavailable');
    });
    return () => { version++; stop(); };
  }, [verified, ownEmail]);

  useEffect(() => {
    if (!showCloud) return;
    const session = createCloudWorkspace(user.uid, (status) => {
      setSync(status);
      onSyncStatus(status);
    }, () => setMessage('cloudUnavailable'), ownEmail);
    sessionRef.current = session;
    onSessionChange(session);
    return () => {
      session.close();
      sessionRef.current = null;
      onSessionChange(null);
      onSyncStatus('ready');
    };
  }, [showCloud, user.uid, ownEmail, onSessionChange, onSyncStatus]);

  useEffect(() => {
    const session = sessionRef.current;
    if (!session) return;
    session.setLibraries(choices);
    // Roles can change without any of the visible records changing.
    onSessionChange({ ...session });
  }, [choices, showCloud, onSessionChange]);

  useEffect(() => {
    function unload(event: BeforeUnloadEvent) {
      if (!sessionRef.current?.hasChanges() && !pending) return;
      event.preventDefault();
      event.returnValue = true;
    }
    setSignOutGuard((silent) => {
      if (!sessionRef.current?.hasChanges() && !pending) return true;
      if (!silent) setMessage('cloudUnsaved');
      return false;
    });
    window.addEventListener('beforeunload', unload);
    return () => {
      window.removeEventListener('beforeunload', unload);
      setSignOutGuard(() => true);
    };
  }, [setSignOutGuard, pending]);

  function maySwitch() {
    if (!sessionRef.current?.hasChanges() && !pending) return true;
    setMessage('cloudUnsaved');
    return false;
  }

  async function perform(operation: () => Promise<void>) {
    setPending(true);
    setMessage(undefined);
    try {
      await operation();
    } catch {
      error();
    } finally {
      setPending(false);
    }
  }

  function transfer() {
    if (!maySwitch() || !confirm(t('cloudImportConfirm', { email: user.email ?? '' }))) return;
    void perform(async () => {
      const device = await getDeviceId();
      const local = await db.libraries.toArray();
      for (const library of local) {
        await importArchive(user.uid, device, await readLibraryArchive(db, library.id!));
      }
      setMessage(local.length ? 'cloudImportDone' : 'cloudNothingToImport');
    });
  }

  return (
    <section aria-label={t('cloudDisplayedLibraries')} className="grid gap-3 border-t border-slate-200 pt-3">
      <label className="grid gap-1">
        {t('cloudDisplayedLibraries')}
        <select className={control} value={showCloud ? 'account' : 'local'} onChange={(event) => {
          if (maySwitch()) setSource(event.target.value === 'account' ? 'account' : 'local');
        }} disabled={pending || !owned}>
          <option value="account">{t('cloudTitle')}</option>
          <option value="local">{t('cloudLocal')}</option>
        </select>
      </label>
      {showCloud && (sync === 'failed' || sync === 'conflict') && (
        <div className="flex flex-wrap gap-2">
          {sync !== 'conflict' && <button className={control} type="button" onClick={() => sessionRef.current?.retry()}>{t('retryBtn')}</button>}
          <button className={control} type="button" onClick={() => {
            if (confirm(t('cloudReloadConfirm'))) void sessionRef.current?.reload().catch(error);
          }}>{t('cloudReload')}</button>
        </div>
      )}
      <button className={button} type="button" disabled={pending || !owned} onClick={transfer}>{t('cloudImport')}</button>
      {!verified && (
        <div className="grid gap-1 border-t border-slate-200 pt-2">
          <p className="text-sm">{t('cloudVerifyPrompt')}</p>
          <button type="button" className={control} disabled={pending} onClick={() => void perform(async () => {
            await sendVerification(user);
            setMessage('cloudVerificationSent');
          })}>{t('cloudSendVerification')}</button>
          <button type="button" className={control} disabled={pending} onClick={() => void perform(async () => {
            const confirmed = await refreshVerification(user);
            setVerified(confirmed);
            if (!confirmed) setMessage('cloudVerifyPrompt');
          })}>{t('cloudRefreshVerification')}</button>
        </div>
      )}
      {pending && <p role="status">{t('cloudWorking')}</p>}
      {message && <p role={message === 'cloudUnavailable' || message === 'cloudUnsaved' ? 'alert' : 'status'} className="text-sm">{t(message)}</p>}
    </section>
  );
}
