import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ChevronRight, LogIn, Smartphone, TriangleAlert, UserPlus } from 'lucide-react';
import { BrandMark } from './BrandMark';
import { useLanguage } from '../i18n';
import './WelcomeScreen.css';

const AccountForm = lazy(() => import('./AccountForm').then(({ AccountForm }) => ({ default: AccountForm })));

const choices = [
  { view: 'login', label: 'accountLogin', icon: LogIn },
  { view: 'register', label: 'accountRegister', icon: UserPlus },
  { view: 'guest', label: 'welcomeGuest', icon: Smartphone },
] as const;

type View = (typeof choices)[number]['view'] | 'choices';

export function WelcomeScreen({ onContinue }: { onContinue: () => void }) {
  const { t } = useLanguage();
  const [view, setView] = useState<View>('choices');
  const trigger = useRef<(typeof choices)[number]['view']>(null);
  const buttons = useRef<Partial<Record<(typeof choices)[number]['view'], HTMLButtonElement>>>({});
  const warning = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    if (view === 'guest') warning.current?.focus();
    if (view === 'choices' && trigger.current) buttons.current[trigger.current]?.focus();
  }, [view]);

  const goBack = () => setView('choices');

  return (
    <main className="welcome-screen">
      <div className="welcome-book">
        <header className="welcome-brand">
          <span className="welcome-logo"><BrandMark /></span>
          <h1>{t('appTitle')}</h1>
          <p>{t('welcomeDescription')}</p>
        </header>

        <div className="welcome-options">
          {view === 'choices' && (
            <div className="welcome-choices">
              {choices.map(({ view: target, label, icon: Icon }) => (
                <button key={target} type="button" ref={(element) => {
                  if (element) buttons.current[target] = element;
                }} onClick={() => {
                  trigger.current = target;
                  setView(target);
                }}>
                  <Icon size={18} aria-hidden="true" />
                  <span>{t(label)}</span>
                  <ChevronRight size={18} aria-hidden="true" />
                </button>
              ))}
            </div>
          )}
          {view === 'guest' && (
            <section aria-labelledby="welcome-local-heading" onKeyDown={(event) => {
              if (event.key === 'Escape') goBack();
            }}>
              <div className="welcome-warning">
                <h2 ref={warning} id="welcome-local-heading" tabIndex={-1}>
                  <TriangleAlert size={18} aria-hidden="true" />{t('welcomeLocalTitle')}
                </h2>
                <p>{t('welcomeLocalWarning')}</p>
              </div>
              <div className="welcome-confirm">
                <button type="button" onClick={goBack}>{t('welcomeBack')}</button>
                <button type="button" className="welcome-primary" onClick={onContinue}>{t('welcomeGuest')}</button>
              </div>
            </section>
          )}
          {(view === 'login' || view === 'register') && (
            <Suspense fallback={<p role="status">{t('accountLoading')}</p>}>
              <AccountForm key={view} initialMode={view} onBack={goBack} />
            </Suspense>
          )}
        </div>
      </div>
    </main>
  );
}
