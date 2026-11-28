import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { db } from '../db/db';
import { useLanguage, type TranslationKey } from '../i18n';
import { refreshVerification, sendVerification } from '../firebase/auth';
import {
  changeMembership, createCloudLibrary, deleteCloudLibrary, getCloudLibrary, importArchive,
  normalizeEmail, watchMembers, watchOwnedLibraries, watchShares,
  type CloudLibrary, type LibraryRole, type Membership, type ShareRole,
} from '../firebase/cloudLibrary';
import { openCloudSession, type CloudSession, type SyncStatus } from '../firebase/cloudSession';
import { readLibraryArchive } from '../firebase/libraryArchive';

const deviceKey = 'knihovnik_cloud_import_device';
const control = 'rounded-lg border border-slate-300 bg-white px-3 py-2 disabled:opacity-50';
const button = 'rounded-lg bg-indigo-600 px-3 py-2 text-sm font-medium text-on-accent disabled:opacity-50';

function getDeviceId() {
  const saved = localStorage.getItem(deviceKey);
  if (saved) return saved;
  const id = crypto.randomUUID();
  localStorage.setItem(deviceKey, id);
  return id;
}

interface LibraryChoice { library: CloudLibrary; role: LibraryRole }

interface CloudLibraryPanelProps {
  user: User;
  onSessionChange: (session: CloudSession | null) => void;
  onSessionName: (name: string) => void;
  onSyncStatus: (status: SyncStatus) => void;
  setSignOutGuard: (guard: () => boolean) => void;
}

export function CloudLibraryPanel({ user, onSessionChange, onSessionName, onSyncStatus, setSignOutGuard }: CloudLibraryPanelProps) {
  const { t } = useLanguage();
  const [owned, setOwned] = useState<CloudLibrary[]>();
  const [shared, setShared] = useState<LibraryChoice[]>([]);
  const [verified, setVerified] = useState(user.emailVerified);
  const [selection, setSelection] = useState('');
  const [active, setActive] = useState<CloudLibrary>();
  const [sync, setSync] = useState<SyncStatus>('ready');
  const [members, setMembers] = useState<Membership[]>([]);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<TranslationKey>();
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<ShareRole>('reader');
  const [name, setName] = useState('');
  const sessionRef = useRef<CloudSession>(null);
  const autoOpen = useRef(true);
  const choices: LibraryChoice[] = [
    ...(owned?.map((library) => ({ library, role: 'owner' as const })) ?? []),
    ...shared,
  ];
  const choice = choices.find((item) => item.library.id === selection);
  const selectedRole = choice?.role;
  const canManage = active?.id === selection && selectedRole === 'owner';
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

  const firstLibrary = owned?.[0]?.id ?? (owned ? shared[0]?.library.id : undefined);
  useEffect(() => {
    if (autoOpen.current && firstLibrary) {
      autoOpen.current = false;
      setSelection(firstLibrary);
    }
  }, [firstLibrary]);

  useEffect(() => {
    if (!selection || !selectedRole) return;
    let current = true;
    onSyncStatus('ready');
    async function open() {
      try {
        const library = await getCloudLibrary(selection);
        const session = await openCloudSession(library, selectedRole!, user.uid,
          (status) => {
            if (current) {
              setSync(status);
              onSyncStatus(status);
            }
          },
          () => {
            if (!current) return;
            onSessionChange(null);
            setActive(undefined);
            setSelection('');
            setMessage('cloudUnavailable');
          },
          (updated) => {
            if (current) {
              setActive(updated);
              onSessionName(updated.name);
            }
          },
        );
        if (!current) {
          session.close();
          return;
        }
        setSync('ready');
        sessionRef.current = session;
        onSessionChange(session);
        setActive(library);
        onSessionName(library.name);
      } catch {
        if (current) {
          setSelection('');
          setMessage('cloudUnavailable');
        }
      }
    }
    void open();
    return () => {
      current = false;
      sessionRef.current?.close();
      sessionRef.current = null;
      onSessionChange(null);
      onSessionName('');
    };
  }, [selection, selectedRole, user.uid, onSessionChange, onSessionName, onSyncStatus]);

  useEffect(() => {
    if (!canManage) return;
    return watchMembers(selection, setMembers, () => setMessage('cloudUnavailable'));
  }, [canManage, selection]);

  useEffect(() => {
    function unload(event: BeforeUnloadEvent) {
      if (!sessionRef.current?.hasChanges() && !pending) return;
      event.preventDefault();
      event.returnValue = true;
    }
    setSignOutGuard(() => {
      if (!sessionRef.current?.hasChanges() && !pending) return true;
      setMessage('cloudUnsaved');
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

  function select(id: string) {
    if (!maySwitch()) return;
    autoOpen.current = false;
    setSelection(id);
    setActive(undefined);
    setMembers([]);
    setMessage(undefined);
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
      const device = getDeviceId();
      const local = await db.libraries.toArray();
      for (const library of local) {
        await importArchive(user.uid, device, await readLibraryArchive(db, library.id!));
      }
      setMessage(local.length ? 'cloudImportDone' : 'cloudNothingToImport');
    });
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || !maySwitch()) return;
    void perform(async () => {
      const id = await createCloudLibrary(user.uid, name.trim());
      autoOpen.current = false;
      setSelection(id);
      setActive(undefined);
      setMembers([]);
      setName('');
      setMessage('cloudCreated');
    });
  }

  function share(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canManage) return;
    const recipient = normalizeEmail(email);
    if (!recipient || recipient === ownEmail || recipient.includes('/') || recipient.length > 254) {
      setMessage('cloudInvalidEmail');
      return;
    }
    void perform(async () => {
      await changeMembership(selection, recipient, role);
      setEmail('');
      setMessage('cloudShareSaved');
    });
  }

  return (
    <section aria-label={t('cloudTitle')} className="grid gap-3 border-t border-slate-200 pt-3">
      <label className="grid gap-1">
        {t('cloudTitle')}
        <select className={control} value={choice ? selection : ''} onChange={(event) => select(event.target.value)} disabled={pending}>
          <option value="">{t('cloudLocal')}</option>
          {choices.map(({ library, role: optionRole }) => (
            <option key={library.id} value={library.id}>
              {active?.id === library.id ? active.name : library.name} ({t(optionRole === 'owner' ? 'cloudOwner' : optionRole === 'editor' ? 'cloudEditor' : 'cloudReader')})
            </option>
          ))}
        </select>
      </label>
      {active?.id !== selection && choice && <p role="status">{t('cloudLoading')}</p>}
      {active?.id === selection && <p className="text-sm" role="status">{t(sync === 'ready' ? 'cloudOnline' : sync === 'saving' ? 'cloudSaving' : sync === 'conflict' ? 'cloudConflict' : 'cloudSyncFailed')}</p>}
      {active?.id === selection && (sync === 'failed' || sync === 'conflict') && (
        <div className="flex flex-wrap gap-2">
          {sync !== 'conflict' && <button className={control} type="button" onClick={() => sessionRef.current?.retry()}>{t('retryBtn')}</button>}
          <button className={control} type="button" onClick={() => {
            if (confirm(t('cloudReloadConfirm'))) void sessionRef.current?.reload().catch(error);
          }}>{t('cloudReload')}</button>
        </div>
      )}
      <button className={button} type="button" disabled={pending || !owned} onClick={transfer}>{t('cloudImport')}</button>
      <form className="grid gap-1" onSubmit={create}>
        <label className="grid gap-1">
          {t('cloudNew')}
          <input className={control} value={name} maxLength={2000} required onChange={(event) => setName(event.target.value)} />
        </label>
        <button className={control} type="submit" disabled={pending || !owned}>{t('cloudCreate')}</button>
      </form>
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
      {canManage && (
        <>
          <form className="grid gap-2 border-t border-slate-200 pt-2" onSubmit={share}>
            <label className="grid gap-1">
              {t('cloudShareEmail')}
              <input className={control} type="email" value={email} autoComplete="off" maxLength={254}
                required onChange={(event) => setEmail(event.target.value)} />
            </label>
            <label className="grid gap-1">
              {t('cloudRole')}
              <select className={control} value={role} onChange={(event) => setRole(event.target.value as ShareRole)}>
                <option value="reader">{t('cloudReader')}</option>
                <option value="editor">{t('cloudEditor')}</option>
              </select>
            </label>
            <button className={button} type="submit" disabled={pending}>{t('cloudSaveAccess')}</button>
          </form>
          <ul className="grid gap-2">
            {members.map((member) => (
              <li key={member.email} className="flex flex-wrap items-center justify-between gap-1 text-sm wrap-anywhere">
                <span>{member.email} · {t(member.role === 'editor' ? 'cloudEditor' : 'cloudReader')}</span>
                <button className={control} type="button" disabled={pending} onClick={() => void perform(async () => {
                  await changeMembership(selection, member.email, null);
                  setMessage('cloudShareSaved');
                })}>{t('cloudRemoveAccess')}</button>
              </li>
            ))}
          </ul>
          <button className="rounded-lg border border-danger px-3 py-2 text-danger" type="button" disabled={pending}
            onClick={() => {
              if (!maySwitch() || !confirm(t('confirmDeleteLibrary'))) return;
              void perform(async () => {
                setSelection('');
                await deleteCloudLibrary(active!);
                setMessage('cloudDeleted');
              });
            }}>{t('cloudDelete')}</button>
        </>
      )}
      {pending && <p role="status">{t('cloudWorking')}</p>}
      {message && <p role={message === 'cloudUnavailable' || message === 'cloudUnsaved' ? 'alert' : 'status'} className="text-sm">{t(message)}</p>}
    </section>
  );
}
