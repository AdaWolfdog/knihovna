import type { CloudSession, SyncStatus } from '../firebase/cloudSession';
import { lazy, Suspense, useCallback, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { useLanguage } from '../i18n';
import { logOut } from '../firebase/auth';
import { AccountForm } from './AccountForm';

const CloudLibraryPanel = lazy(() => import('./CloudLibraryPanel')
  .then(({ CloudLibraryPanel }) => ({ default: CloudLibraryPanel })));

interface AccountPanelProps {
  user: User | null | undefined;
  onSessionChange: (session: CloudSession | null) => void;
  onSessionName: (name: string) => void;
  onSyncStatus: (status: SyncStatus) => void;
}

export function AccountPanel({ user, onSessionChange, onSessionName, onSyncStatus }: AccountPanelProps) {
  const beforeSignOut = useRef<() => boolean>(() => true);
  const setSignOutGuard = useCallback((guard: () => boolean) => { beforeSignOut.current = guard; }, []);
  const { t } = useLanguage();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function disconnect() {
    if (!beforeSignOut.current()) return;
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

  const actionClass = 'rounded-lg bg-indigo-600 px-3 py-2 font-medium text-on-accent disabled:opacity-50';

  return (
    <details className="mx-auto mt-4 w-full max-w-6xl px-4 text-slate-900">
      <summary className="w-fit cursor-pointer font-medium">{t('accountTitle')}</summary>
      <div className="mt-2 grid max-w-sm gap-3 rounded-xl border border-slate-200 bg-white p-4">
        {user === undefined ? <p role="status">{t('accountLoading')}</p> : user ? (
          <>
            <p className="wrap-anywhere">{t('accountSignedIn', { email: user.email ?? '' })}</p>
            <button className={actionClass} type="button" disabled={pending} onClick={() => void disconnect()}>
              {t('accountLogout')}
            </button>
            <Suspense fallback={null}>
              <CloudLibraryPanel key={user.uid} user={user} onSessionChange={onSessionChange}
                onSessionName={onSessionName} onSyncStatus={onSyncStatus} setSignOutGuard={setSignOutGuard} />
            </Suspense>
          </>
        ) : (
          <AccountForm />
        )}
        {!user && <p className="text-sm text-slate-600">{t('accountLocalData')}</p>}
        {failed && user && <p role="alert">{t('accountLogoutFailed')}</p>}
      </div>
    </details>
  );
}
