import type { CloudSession, SyncStatus } from '../firebase/cloudSession';
import { lazy, Suspense, useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import type { User } from 'firebase/auth';
import { useLanguage, type TranslationKey } from '../i18n';
import { logIn, logOut, registerAccount, resetPassword, watchAccount } from '../firebase/auth';

const CloudLibraryPanel = lazy(() => import('./CloudLibraryPanel')
  .then(({ CloudLibraryPanel }) => ({ default: CloudLibraryPanel })));

interface AccountPanelProps {
  onSessionChange: (session: CloudSession | null) => void;
  onSessionName: (name: string) => void;
  onSyncStatus: (status: SyncStatus) => void;
}

export function AccountPanel({ onSessionChange, onSessionName, onSyncStatus }: AccountPanelProps) {
  const beforeSignOut = useRef<() => boolean>(() => true);
  const setSignOutGuard = useCallback((guard: () => boolean) => { beforeSignOut.current = guard; }, []);
  const { t } = useLanguage();
  const [user, setUser] = useState<User | null | undefined>();
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<TranslationKey | ''>('');
  const [failed, setFailed] = useState(false);
  const id = useId();

  useEffect(() => watchAccount(setUser), []);

  function changeMode(next: typeof mode) {
    setMode(next);
    setPassword('');
    setMessage('');
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setMessage('');
    setFailed(false);
    try {
      if (mode === 'reset') {
        await resetPassword(email);
        setMessage('accountResetSent');
      } else {
        await (mode === 'register' ? registerAccount(email, password) : logIn(email, password));
      }
      setPassword('');
    } catch {
      setFailed(true);
      setMessage(mode === 'login'
        ? 'accountLoginFailed'
        : mode === 'register'
          ? 'accountRegisterFailed'
          : 'accountResetFailed');
    } finally {
      setPending(false);
    }
  }

  async function disconnect() {
    if (!beforeSignOut.current()) return;
    setPending(true);
    setMessage('');
    try {
      await logOut();
      setMode('login');
    } catch {
      setFailed(true);
      setMessage('accountLogoutFailed');
    } finally {
      setPending(false);
    }
  }

  const action = mode === 'register' ? t('accountRegister') : mode === 'reset' ? t('accountReset') : t('accountLogin');
  const fieldClass = 'block w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900';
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
          <form className="grid gap-3" onSubmit={submit}>
            <label htmlFor={`${id}-email`}>
              {t('accountEmail')}
              <input id={`${id}-email`} className={fieldClass} type="email" autoComplete="email"
                value={email} required onChange={(event) => setEmail(event.target.value)} />
            </label>
            {mode !== 'reset' && (
              <label htmlFor={`${id}-password`}>
                {t('accountPassword')}
                <input id={`${id}-password`} className={fieldClass} type="password"
                  autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                  value={password} minLength={mode === 'register' ? 6 : undefined} required onChange={(event) => setPassword(event.target.value)} />
              </label>
            )}
            <button className={actionClass} type="submit" disabled={pending}>{action}</button>
            <div className="flex flex-wrap gap-x-4 gap-y-2">
              {mode === 'login' ? (
                <>
                  <button className="underline" type="button" disabled={pending} onClick={() => changeMode('register')}>{t('accountRegister')}</button>
                  <button className="underline" type="button" disabled={pending} onClick={() => changeMode('reset')}>{t('accountForgot')}</button>
                </>
              ) : (
                <button className="underline" type="button" disabled={pending} onClick={() => changeMode('login')}>{t('accountBack')}</button>
              )}
            </div>
          </form>
        )}
        {!user && <p className="text-sm text-slate-600">{t('accountLocalData')}</p>}
        {message && <p role={failed ? 'alert' : 'status'}>{t(message)}</p>}
      </div>
    </details>
  );
}
