import { DatabaseContext, useDatabase } from './db/DatabaseContext';
import type { CloudSession, SyncStatus } from './firebase/cloudSession';
import { lazy, Suspense, useState, useEffect } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from './db/db';
import { Header } from './components/Header';
import { ScannerTab } from './components/ScannerTab';
import { LibraryManager } from './components/LibraryManager';
import { BookListTab } from './components/BookListTab';
import { LanguageProvider, useLanguage } from './i18n';

type Tab = 'scan' | 'structure' | 'books';
const ACTIVE_TAB_KEY = 'knihovnik_active_tab';
const AccountPanel = lazy(() => import('./components/AccountPanel').then(({ AccountPanel }) => ({ default: AccountPanel })));

function readActiveTab(): Tab {
  try {
    const saved = sessionStorage.getItem(ACTIVE_TAB_KEY);
    return saved === 'structure' || saved === 'books' ? saved : 'scan';
  } catch {
    return 'scan';
  }
}

function LibraryContent({ tab, setActiveTab }: { tab: Tab; setActiveTab: (tab: Tab) => void }) {
  const { db, cloud, readOnly } = useDatabase();
  const [selectedShelfId, setActiveShelfId] = useState<number | null>(null);
  const activeTab = readOnly ? 'books' : tab;
  const shelves = useLiveQuery(() => db.shelves.toArray(), [db]) || [];

  const activeShelf = shelves.find((shelf) => shelf.id === selectedShelfId) ?? shelves[0];

  return (
    <>
      {activeTab === 'scan' && (
        <ScannerTab activeShelfId={activeShelf?.id ?? null} onNavigateToStructure={() => setActiveTab('structure')} />
      )}
      {activeTab === 'structure' && (
        <LibraryManager
          activeShelfId={activeShelf?.id ?? null}
          setActiveShelfId={setActiveShelfId}
          onSelectShelfForScanning={(shelfId) => {
            setActiveShelfId(shelfId);
            setActiveTab('scan');
          }}
        />
      )}
      {activeTab === 'books' && <BookListTab key={cloud ? 'cloud' : 'local'} />}
    </>
  );
}

function AppContent() {
  const [activeTab, setActiveTabState] = useState(readActiveTab);
  const [session, setSession] = useState<CloudSession | null>(null);
  const [sessionName, setSessionName] = useState('');
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('ready');
  const { t } = useLanguage();

  useEffect(() => {
    void db.transaction('rw', [db.libraries, db.rooms, db.shelves], async () => {
      if (await db.libraries.count()) return;

      const createdAt = new Date();
      const libraryId = await db.libraries.add({ name: 'Hlavní knihovna', createdAt });
      const roomId = await db.rooms.add({ libraryId, name: 'Hlavní místnost', createdAt });
      await db.shelves.add({ libraryId, roomId, name: 'Police A1', createdAt });
    }).catch((error: unknown) => {
      console.error('Failed to initialize the library:', error);
    });
  }, []);

  const setActiveTab = (tab: Tab) => {
    setActiveTabState(tab);
    try {
      sessionStorage.setItem(ACTIVE_TAB_KEY, tab);
    } catch {
      // Navigation still works when browser storage is unavailable.
    }
  };

  return (
    <div className="min-h-screen supports-[height:100dvh]:min-h-dvh bg-slate-100 flex flex-col app-font">
      <Header activeTab={session?.readOnly ? 'books' : activeTab} setActiveTab={setActiveTab} readOnly={session?.readOnly} />
      <Suspense fallback={null}><AccountPanel onSessionChange={setSession} onSessionName={setSessionName} onSyncStatus={setSyncStatus} /></Suspense>

      {session && (
        <div className="mx-auto w-full max-w-6xl px-4 pt-3 text-sm text-slate-700 wrap-anywhere">
          {t('cloudViewing', { name: sessionName })}
          {session.readOnly && ` · ${t('cloudReader')}`}
          {syncStatus !== 'ready' && (
            <p role={syncStatus === 'saving' ? 'status' : 'alert'} className="mt-1">
              {t(syncStatus === 'saving' ? 'cloudSaving' : syncStatus === 'conflict' ? 'cloudConflict' : 'cloudSyncFailed')}
            </p>
          )}
        </div>
      )}
      <main tabIndex={-1} className="grow">
        <DatabaseContext.Provider value={session}>
          <LibraryContent key={session ? `${session.id}:${session.readOnly}` : 'local'} tab={activeTab} setActiveTab={setActiveTab} />
        </DatabaseContext.Provider>
      </main>

      <footer className="bg-white border-t border-slate-200 py-4 px-4 text-center text-xs text-slate-500">
        <div className="flex flex-col sm:flex-row items-center justify-center gap-1 sm:gap-2">
          <span className="font-semibold text-slate-700">
            {t('appTitle')} &copy; {new Date().getFullYear()}
          </span>
          <span className="hidden sm:inline text-slate-400">–</span>
          <span className="text-slate-500">
            {t('footerText')}
          </span>
        </div>
      </footer>
    </div>
  );
}

export function App() {
  return (
    <LanguageProvider>
      <AppContent />
    </LanguageProvider>
  );
}

export default App;
