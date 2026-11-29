import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { logIn, registerAccount, resetPassword } from '../firebase/auth';
import { useLanguage, type TranslationKey } from '../i18n';

type Mode = 'login' | 'register' | 'reset';

export function AccountForm({ initialMode = 'login', onBack }: {
  initialMode?: Mode;
  onBack?: () => void;
}) {
  const { t } = useLanguage();
  const [mode, setMode] = useState(initialMode);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<TranslationKey>();
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => { heading.current?.focus(); }, [mode]);

  function changeMode(next: Mode) {
    setMode(next);
    setPassword('');
    setMessage(undefined);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setMessage(undefined);
    try {
      if (mode === 'reset') {
        await resetPassword(email);
        setMessage('accountResetSent');
      } else {
        await (mode === 'register' ? registerAccount(email, password, remember) : logIn(email, password, remember));
      }
      setPassword('');
    } catch {
      setMessage(mode === 'login' ? 'accountLoginFailed' : mode === 'register' ? 'accountRegisterFailed' : 'accountResetFailed');
    } finally {
      setPending(false);
    }
  }

  const action = mode === 'register' ? t('accountRegister') : mode === 'reset' ? t('accountReset') : t('accountLogin');
  const fieldClass = 'block w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900';

  return (
    <form className="grid gap-3" onSubmit={submit}>
      {onBack && <h2 className="text-lg font-bold" tabIndex={-1} ref={heading}>{action}</h2>}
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
            value={password} minLength={mode === 'register' ? 6 : undefined} required
            onChange={(event) => setPassword(event.target.value)} />
        </label>
      )}
      {mode !== 'reset' && (
        <label className="flex min-h-8 items-center gap-2">
          <input type="checkbox" className="size-4 accent-indigo-600" checked={remember}
            onChange={(event) => setRemember(event.target.checked)} />
          {t('accountRemember')}
        </label>
      )}
      <button className="min-h-11 rounded-lg bg-indigo-600 px-3 py-2 font-medium text-on-accent disabled:opacity-50" type="submit" disabled={pending}>
        {action}
      </button>
      <div className="flex flex-wrap gap-x-4 gap-y-2">
        {onBack && (
          <button className="underline" type="button" disabled={pending} onClick={onBack}>{t('welcomeBack')}</button>
        )}
        {mode === 'login' ? (
          <>
            {!onBack && <button className="underline" type="button" disabled={pending} onClick={() => changeMode('register')}>{t('accountRegister')}</button>}
            <button className="underline" type="button" disabled={pending} onClick={() => changeMode('reset')}>{t('accountForgot')}</button>
          </>
        ) : (mode === 'reset' || !onBack) && (
          <button className="underline" type="button" disabled={pending} onClick={() => changeMode('login')}>{t('accountBack')}</button>
        )}
      </div>
      {message && <p role={message === 'accountResetSent' ? 'status' : 'alert'}>{t(message)}</p>}
    </form>
  );
}
