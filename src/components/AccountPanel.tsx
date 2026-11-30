import type { CloudSession, SyncStatus } from '../firebase/cloudWorkspace';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { useLanguage } from '../i18n';
import { logOut } from '../firebase/auth';
import { UserRound } from 'lucide-react';
import { AccountForm } from './AccountForm';

const CloudLibraryPanel = lazy(() => import('./CloudLibraryPanel')
  .then(({ CloudLibraryPanel }) => ({ default: CloudLibraryPanel })));

interface AccountPanelProps {
  signOutGuard: { current: (silent?: boolean) => boolean };
  user: User | null | undefined;
  onSessionChange: (session: CloudSession | null) => void;
  onSyncStatus: (status: SyncStatus) => void;
}

export function AccountPanel({ user, signOutGuard, onSessionChange, onSyncStatus }: AccountPanelProps) {
  const { t } = useLanguage();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [deleteDialogOpen, setDeleteDialogOpen] = useState(false);
  const [deletePending, setDeletePending] = useState(false);
  const [deletePassword, setDeletePassword] = useState('');
  const [deleteFailed, setDeleteFailed] = useState(false);
  const deleteInFlight = useRef(false);
  const menu = useRef<HTMLDetailsElement>(null);
  const deleteDialog = useRef<HTMLDialogElement>(null);
  const deleteTrigger = useRef<HTMLButtonElement>(null);
  const setSignOutGuard = useCallback((guard: (silent?: boolean) => boolean) => {
    signOutGuard.current = (silent) => !deleteInFlight.current && guard(silent);
  }, [signOutGuard]);

  useEffect(() => {
    if (deleteDialogOpen) deleteDialog.current?.showModal();
  }, [deleteDialogOpen]);

  function closeDeletionDialog() {
    if (deleteInFlight.current) return;
    deleteDialog.current?.close();
    setDeleteDialogOpen(false);
    setDeletePassword('');
    deleteTrigger.current?.focus();
  }

  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      if (!deleteDialog.current?.open && event.target instanceof Node && menu.current?.open && !menu.current.contains(event.target)) {
        menu.current.open = false;
      }
    }
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, []);

  async function disconnect() {
    if (!signOutGuard.current()) return;
    setPending(true);
    setFailed(false);
    try {
      await logOut();
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  }

  async function submitAccountDeletion(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || deleteInFlight.current || !deletePassword) return;
    const canDeleteFresh = signOutGuard.current();
    deleteInFlight.current = true;
    setDeletePending(true);
    setDeleteFailed(false);
    try {
      const { deleteAccountWithPassword, isAccountClosing } = await import('../firebase/deleteAccount');
      if (!canDeleteFresh && !await isAccountClosing(user.uid)) return;
      await deleteAccountWithPassword(deletePassword);
      setDeletePassword('');
      setDeleteDialogOpen(false);
      if (menu.current) menu.current.open = false;
    } catch {
      setDeleteFailed(true);
    } finally {
      deleteInFlight.current = false;
      setDeletePending(false);
    }
  }

  const actionClass = 'rounded-lg bg-indigo-600 px-3 py-2 font-medium text-on-accent disabled:opacity-50';

  return (
    <>
      <details ref={menu} className="relative sm:static" onKeyDown={(event) => {
        if (event.key === 'Escape' && menu.current?.open) {
          menu.current.open = false;
          menu.current.querySelector('summary')?.focus();
        }
      }}>
        <summary aria-label={t('accountTitle')} title={t('accountTitle')}
          className="grid size-8 cursor-pointer list-none place-items-center rounded-lg border border-chrome-line bg-chrome-panel text-chrome-text hover:bg-chrome-hover [&::-webkit-details-marker]:hidden">
          <UserRound className="size-4" aria-hidden="true" />
        </summary>
        <div className="absolute right-0 top-full z-40 mt-2 grid max-h-[calc(100dvh-4rem)] w-[min(24rem,calc(100vw-2rem))] gap-3 overflow-y-auto rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-lg">
          <h2 className="font-semibold">{t('accountTitle')}</h2>
          {user === undefined ? <p role="status">{t('accountLoading')}</p> : user ? (
            <>
              <p className="wrap-anywhere">{t('accountSignedIn', { email: user.email ?? '' })}</p>
              <button className={actionClass} type="button" disabled={pending || deletePending} onClick={() => void disconnect()}>
                {t('accountLogout')}
              </button>
              <button
                ref={deleteTrigger}
                className="rounded-lg border border-danger-outline bg-danger/10 px-3 py-2 text-sm font-medium text-danger hover:bg-danger/15 disabled:opacity-50 cursor-pointer"
                type="button"
                disabled={pending || deletePending}
                onClick={() => {
                  setDeleteFailed(false);
                  setDeletePassword('');
                  setDeleteDialogOpen(true);
                }}
              >
                {t('accountDeleteAction')}
              </button>
              <Suspense fallback={null}>
                <CloudLibraryPanel key={user.uid} user={user} onSessionChange={onSessionChange}
                  onSyncStatus={onSyncStatus} setSignOutGuard={setSignOutGuard} />
              </Suspense>
            </>
          ) : (
            <AccountForm />
          )}
          {!user && <p className="text-sm text-slate-600">{t('accountLocalData')}</p>}
          {failed && user && <p role="alert">{t('accountLogoutFailed')}</p>}
        </div>
      </details>
      {deleteDialogOpen && user && (
        <dialog
          ref={deleteDialog}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="account-delete-title"
          aria-describedby="account-delete-warning"
          onCancel={(event) => {
            event.preventDefault();
            closeDeletionDialog();
          }}
          className="m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-auto rounded-2xl border border-danger-outline bg-white p-5 text-slate-900 shadow-2xl backdrop:bg-overlay/60"
        >
          <h2 id="account-delete-title" className="text-lg font-bold">{t('accountDeleteTitle')}</h2>
          <p id="account-delete-warning" className="mt-2 text-sm text-slate-700">{t('accountDeleteWarning')}</p>
          <form onSubmit={(event) => void submitAccountDeletion(event)} className="mt-4 grid gap-3">
            <label htmlFor="account-delete-password" className="text-sm font-semibold">{t('accountDeletePasswordLabel')}</label>
            <input
              autoFocus
              id="account-delete-password"
              type="password"
              autoComplete="current-password"
              value={deletePassword}
              onChange={(event) => setDeletePassword(event.target.value)}
              disabled={deletePending}
              className="h-11 w-full rounded-xl border border-slate-300 px-3 text-sm focus:ring-2 focus:ring-danger-outline outline-none disabled:opacity-60"
            />
            {deleteFailed && <p role="alert" className="text-sm text-danger">{t('accountDeleteError')}</p>}
            <div className="mt-1 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                disabled={deletePending}
                onClick={closeDeletionDialog}
                className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-medium disabled:opacity-50 cursor-pointer"
              >
                {t('accountDeleteCancel')}
              </button>
              <button
                type="submit"
                disabled={deletePending || !deletePassword}
                className="rounded-lg bg-danger px-3 py-2 text-sm font-semibold text-on-danger disabled:opacity-50 cursor-pointer"
              >
                {deletePending ? t('accountDeleteWorking') : t('accountDeleteConfirm')}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </>
  );
}
