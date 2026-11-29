import type React from 'react';
import { QrCode, Library as LibraryIcon, Download, Globe } from 'lucide-react';
import { BrandMark } from './BrandMark';
import { useLanguage, LANGUAGES, type Language } from '../i18n';
import { FontSelect } from './FontSelect';
import { ThemeSelect } from './ThemeSelect';

interface HeaderProps {
  activeTab: 'scan' | 'structure' | 'books';
  account?: React.ReactNode;
  setActiveTab: (tab: 'scan' | 'structure' | 'books') => void;
}

export const Header: React.FC<HeaderProps> = ({
  activeTab,
  setActiveTab,
  account,
}) => {
  const { language, setLanguage, t } = useLanguage();
  const selectedLanguage = LANGUAGES.find((option) => option.code === language) ?? LANGUAGES[0];

  return (
    <header id="app-header" className={`bg-chrome text-chrome-text shadow-md sticky top-0 z-30 transition-all ${activeTab === 'scan' ? '' : 'mobile-landscape-compact-header'}`}>
      <div className={`max-w-6xl mx-auto px-4 py-3 relative ${account ? 'max-sm:pr-14' : ''}`}>
        <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center lg:justify-between">
          <div className="app-header-top-row flex min-w-0 items-center justify-between gap-2">
            <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
              <div className="p-2 bg-indigo-600 rounded-lg shrink-0">
                <BrandMark className="w-5 h-5 sm:w-6 sm:h-6 text-on-accent" />
              </div>
              <h1 className="min-w-0 shrink-0 text-lg sm:text-xl font-bold tracking-tight text-chrome-text my-0 leading-tight truncate">
                {t('appTitle')}
              </h1>

              <div className="flex items-center gap-1 shrink-0">
                <div className="relative inline-flex items-center shrink-0">
                  <div className="flex h-8 min-w-8 items-center justify-center gap-1 bg-chrome-panel/90 hover:bg-chrome-hover border border-chrome-line rounded-lg px-2 py-1 text-xs text-chrome-text transition shadow-inner focus-within:ring-2 focus-within:ring-chrome-muted">
                    <Globe className="w-3.5 h-3.5 text-chrome-muted shrink-0 hidden sm:inline" />
                    <span className="text-sm sm:hidden" aria-hidden="true">
                      {language === 'emoji' ? '🌸' : selectedLanguage.flag ?? selectedLanguage.label}
                    </span>
                    <select
                      value={language}
                      onChange={(e) => setLanguage(e.target.value as Language)}
                      aria-label="Výběr jazyka"
                      className="absolute inset-0 size-full cursor-pointer bg-transparent text-xs font-medium text-chrome-text opacity-0 focus:outline-hidden sm:static sm:size-auto sm:py-0.5 sm:pr-1 sm:opacity-100"
                      data-testid="language-select"
                    >
                      {LANGUAGES.map((lang) => (
                        <option
                          key={lang.code}
                          value={lang.code}
                          className="bg-chrome text-chrome-text py-1"
                        >
                          {lang.flag ? `${lang.flag} ${lang.label}` : lang.label}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <ThemeSelect />
                <FontSelect />
              </div>
            </div>

          </div>

          <div className="contents sm:relative sm:ml-auto sm:flex sm:items-center sm:gap-2">
            {account && <div className="app-header-account absolute right-4 top-3 z-40 sm:static">{account}</div>}
            <nav className="app-tab-bar flex bg-chrome-panel p-1 sm:rounded-lg">
            {([
              ['scan', 'navScan', QrCode],
              ['structure', 'navStructure', LibraryIcon],
              ['books', 'navBooks', Download],
            ] as const).map(([tab, label, Icon]) => (
              <button
                key={tab}
                type="button"
                aria-current={activeTab === tab ? 'page' : undefined}
                onClick={() => setActiveTab(tab)}
                className={`flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-1 rounded-md px-1 text-xs font-medium transition-colors cursor-pointer max-sm:wrap-anywhere sm:min-h-0 sm:flex-none sm:flex-row sm:gap-1.5 sm:px-3 sm:py-1.5 sm:text-sm ${
                  activeTab === tab
                    ? 'bg-indigo-600 text-on-accent shadow'
                    : 'text-chrome-muted hover:text-chrome-text hover:bg-chrome-hover'
                }`}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span>{t(label)}</span>
              </button>
            ))}
            </nav>
          </div>
        </div>
      </div>
    </header>
  );
};
