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
  const setSignOutGuard = useCallback((guard: (silent?: boolean) => boolean) => { signOutGuard.current = guard; }, [signOutGuard]);
  const { t } = useLanguage();
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const menu = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && menu.current?.open && !menu.current.contains(event.target)) {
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

  const actionClass = 'rounded-lg bg-indigo-600 px-3 py-2 font-medium text-on-accent disabled:opacity-50';

  return (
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
            <button className={actionClass} type="button" disabled={pending} onClick={() => void disconnect()}>
              {t('accountLogout')}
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
  );
}
