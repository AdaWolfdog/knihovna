import { useEffect, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import { useLanguage, type TranslationKey } from '../i18n';
import { logOut, refreshVerification, sendVerification } from '../firebase/auth';

type Action = 'resend' | 'check' | 'signOut';

export function EmailVerificationScreen({ user, onVerified }: { user: User; onVerified: () => void }) {
  const { t } = useLanguage();
  const [pending, setPending] = useState<Action | null>(null);
  const [message, setMessage] = useState<TranslationKey>();
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => { heading.current?.focus(); }, []);

  async function resend() {
    if (pending) return;
    setPending('resend');
    setMessage(undefined);
    try {
      await sendVerification(user);
      setMessage('emailVerificationSent');
    } catch {
      setMessage('emailVerificationSendFailed');
    } finally {
      setPending(null);
    }
  }

  async function checkVerification() {
    if (pending) return;
    setPending('check');
    setMessage(undefined);
    try {
      if (await refreshVerification(user)) {
        onVerified();
      } else {
        setMessage('emailVerificationNotVerified');
      }
    } catch {
      setMessage('emailVerificationRefreshFailed');
    } finally {
      setPending(null);
    }
  }

  async function signOut() {
    if (pending) return;
    setPending('signOut');
    setMessage(undefined);
    try {
      await logOut();
    } catch {
      setMessage('emailVerificationSignOutFailed');
      setPending(null);
    }
  }

  const buttonClass = 'min-h-11 rounded-xl px-4 py-2 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:cursor-wait disabled:opacity-60';

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-100 p-4 text-slate-900 app-font">
      <section className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-7">
        <h1 ref={heading} tabIndex={-1} className="text-xl font-bold tracking-tight">
          {t('emailVerificationTitle')}
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-slate-600">
          {t('emailVerificationDescription', { email: user.email ?? '' })}
        </p>

        <div className="mt-5 grid gap-2 sm:grid-cols-2">
          <button type="button" className={`${buttonClass} bg-indigo-600 text-on-accent hover:bg-indigo-700 sm:col-span-2`}
            disabled={pending !== null} onClick={() => void checkVerification()}>
            {t('emailVerificationCheck')}
          </button>
          <button type="button" className={`${buttonClass} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}
            disabled={pending !== null} onClick={() => void resend()}>
            {t('emailVerificationResend')}
          </button>
          <button type="button" className={`${buttonClass} border border-slate-300 bg-white text-slate-700 hover:bg-slate-50`}
            disabled={pending !== null} onClick={() => void signOut()}>
            {t('emailVerificationSignOut')}
          </button>
        </div>

        {pending && <p role="status" className="mt-3 text-sm text-slate-600">{t('accountLoading')}</p>}
        {message && <p role={message.endsWith('Failed') ? 'alert' : 'status'} className="mt-3 text-sm text-slate-700">{t(message)}</p>}
      </section>
    </main>
  );
}
