import { acceptWelcome, needsWelcome } from './firebase/accountSession';
import type { User } from 'firebase/auth';
import { DatabaseContext, useDatabase } from './db/DatabaseContext';
import type { CloudSession, SyncStatus } from './firebase/cloudWorkspace';
import type { CloudShelfReference } from './firebase/workspaceArchive';
import { lazy, Suspense, useState, useEffect, useRef } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from './db/db';
import { Header } from './components/Header';
import { LanguageProvider, useLanguage } from './i18n';

type Tab = 'scan' | 'structure' | 'books';
const ACTIVE_TAB_KEY = 'knihovnik_active_tab';
const WELCOME_SEEN_KEY = 'knihovnik_welcome_seen';
const ScannerTab = lazy(() => import('./components/ScannerTab').then((module) => ({ default: module.ScannerTab })));
const LibraryManager = lazy(() => import('./components/LibraryManager').then((module) => ({ default: module.LibraryManager })));
const BookListTab = lazy(() => import('./components/BookListTab').then((module) => ({ default: module.BookListTab })));
const WelcomeScreen = lazy(() => import('./components/WelcomeScreen').then((module) => ({ default: module.WelcomeScreen })));
const EmailVerificationScreen = lazy(() => import('./components/EmailVerificationScreen').then((module) => ({ default: module.EmailVerificationScreen })));
const AccountPanel = lazy(() => import('./components/AccountPanel').then(({ AccountPanel }) => ({ default: AccountPanel })));

function readActiveTab(): Tab {
  try {
    const saved = sessionStorage.getItem(ACTIVE_TAB_KEY);
    return saved === 'structure' || saved === 'books' ? saved : 'scan';
  } catch {
    return 'scan';
  }
}

function readShelfSelection(key: string): unknown {
  try { return JSON.parse(sessionStorage.getItem(key) ?? 'null'); } catch { return null; }
}

function storeShelfSelection(key: string, selection: number | CloudShelfReference | null) {
  try {
    if (selection === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, JSON.stringify(selection));
  } catch {
    // Navigation still works when browser storage is unavailable.
  }
}

function LibraryContent({ tab, setActiveTab, syncStatus, session }: {
  tab: Tab;
  setActiveTab: (tab: Tab) => void;
  syncStatus: SyncStatus;
  session: CloudSession | null;
}) {
  const { db, canEdit } = useDatabase();
  const storageKey = 'knihovnik_active_shelf:' + (session?.id ?? db.name);
  const [savedSelection] = useState(() => readShelfSelection(storageKey));
  const [selection, setSelection] = useState<{ id: number | null }>();
  let restoredId: number | undefined;
  if (session && Array.isArray(savedSelection) && typeof savedSelection[0] === 'string'
    && Number.isSafeInteger(savedSelection[1])) {
    restoredId = session.shelfLocalId([savedSelection[0], savedSelection[1]]);
  } else if (!session && typeof savedSelection === 'number' && Number.isSafeInteger(savedSelection) && savedSelection > 0) {
    restoredId = savedSelection;
  }
  const selectedShelfId = selection ? selection.id : restoredId ?? null;
  const setActiveShelfId = (id: number | null) => {
    setSelection({ id });
    if (!session || id === null) storeShelfSelection(storageKey, id);
    else {
      const reference = session.shelfReference(id);
      if (reference) storeShelfSelection(storageKey, reference);
    }
  };
  useEffect(() => {
    if (session && selection?.id != null && syncStatus === 'ready') {
      const reference = session.shelfReference(selection.id);
      if (reference) storeShelfSelection(storageKey, reference);
    }
  }, [session, selection, syncStatus, storageKey]);

  const scanShelf = useLiveQuery(async () => {
    if (tab !== 'scan') return null;
    const selected = selectedShelfId === null ? undefined : await db.shelves.get(selectedShelfId);
    if (selected && canEdit(selected.libraryId)) return selected;
    const fallback = session
      ? await db.shelves.filter((shelf) => canEdit(shelf.libraryId)).first()
      : await db.shelves.toCollection().first();
    return fallback ?? null;
  }, [tab, db, session, canEdit, selectedShelfId, syncStatus]);

  return (
    <>
      {tab === 'scan' && (
        <ScannerTab syncStatus={syncStatus} activeShelfId={scanShelf?.id ?? null} onNavigateToStructure={() => setActiveTab('structure')} />
      )}
      {tab === 'structure' && (
        <LibraryManager
          activeShelfId={selectedShelfId}
          setActiveShelfId={setActiveShelfId}
          onSelectShelfForScanning={(shelfId) => {
            setActiveShelfId(shelfId);
            setActiveTab('scan');
          }}
        />
      )}
      {tab === 'books' && <BookListTab key={session ? 'cloud' : 'local'} />}
    </>
  );
}

function AppContent({ user, signOutGuard }: { user: User | null; signOutGuard: { current: (silent?: boolean) => boolean } }) {
  const [activeTab, setActiveTabState] = useState(readActiveTab);
  const [session, setSession] = useState<CloudSession | null>(null);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>('ready');
  const { t } = useLanguage();

  useEffect(() => {
    async function initializeLocalLibrary() {
      if (await db.libraries.count()) return;
      await db.transaction('rw', [db.libraries, db.rooms, db.shelves], async () => {
        if (await db.libraries.count()) return;

        const createdAt = new Date();
        const libraryId = await db.libraries.add({ name: 'Hlavní knihovna', createdAt });
        const roomId = await db.rooms.add({ libraryId, name: 'Hlavní místnost', createdAt });
        await db.shelves.add({ libraryId, roomId, name: 'Police A1', createdAt });
      });
    }
    void initializeLocalLibrary().catch((error: unknown) => {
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
    <div className="app-shell min-h-screen supports-[height:100dvh]:min-h-dvh bg-slate-100 flex flex-col app-font">
      <Header activeTab={activeTab} setActiveTab={setActiveTab} account={
        <Suspense fallback={null}>
          <AccountPanel signOutGuard={signOutGuard} user={user} onSessionChange={setSession} onSyncStatus={setSyncStatus} />
        </Suspense>
      } />

      {session && syncStatus !== 'ready' && (
        <div className="mx-auto w-full max-w-6xl px-4 pt-3 text-sm text-slate-700 wrap-anywhere">
          <p role={syncStatus === 'failed' || syncStatus === 'conflict' ? 'alert' : 'status'} className="mt-1">
              {t(syncStatus === 'loading' ? 'cloudLoading'
                : syncStatus === 'saving' ? 'cloudSaving'
                  : syncStatus === 'conflict' ? 'cloudConflict'
                    : session.hasRecoveredData() ? 'cloudPreviousRevision' : 'cloudSyncFailed')}
          </p>
        </div>
      )}
      <main tabIndex={-1} className="grow">
        <DatabaseContext.Provider value={session}>
          <Suspense fallback={<p role="status" className="p-4 text-sm text-slate-600">{t('cloudLoading')}</p>}>
            <LibraryContent key={session?.id ?? 'local'} tab={activeTab} setActiveTab={setActiveTab} syncStatus={syncStatus} session={session} />
          </Suspense>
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

function rememberEntry() {
  try {
    localStorage.setItem(WELCOME_SEEN_KEY, '1');
  } catch {
    // The current session can continue when browser storage is unavailable.
  }
}

function AppEntry() {
  const { t } = useLanguage();
  const [user, setUser] = useState<User | null | undefined>();
  const [verifiedUid, setVerifiedUid] = useState<string | null>(null);
  const signOutGuard = useRef<(silent?: boolean) => boolean>(() => true);
  const [canEnter, setCanEnter] = useState<boolean | undefined>(() => {
    try {
      if (needsWelcome()) return false;
      return localStorage.getItem(WELCOME_SEEN_KEY) === '1' ? true : undefined;
    } catch {
      return undefined;
    }
  });

  useEffect(() => {
    let active = true;
    let stop: (() => void) | undefined;
    void import('./firebase/auth').then(({ watchAccount }) => {
      if (!active) return;
      stop = watchAccount((next, showWelcome) => {
        if (!active) return;
        if (next?.emailVerified) {
          setVerifiedUid(next.uid);
          rememberEntry();
          setCanEnter(true);
        } else if (next) {
          setVerifiedUid(null);
          setCanEnter(false);
        } else {
          setVerifiedUid(null);
          if (showWelcome) setCanEnter(false);
        }
        setUser(next);
      }, () => signOutGuard.current(true));
    }).catch(() => {
      if (active) {
        setUser(null);
        setCanEnter(false);
      }
    });
    return () => {
      active = false;
      stop?.();
    };
  }, []);

  useEffect(() => {
    if (canEnter !== undefined) return;
    let active = true;
    // Installations that already have a local library have been opened before.
    void db.libraries.count().then((count) => {
      if (active) setCanEnter(!needsWelcome() && count > 0);
    }).catch(() => {
      if (active) setCanEnter(false);
    });
    return () => { active = false; };
  }, [canEnter]);

  if (user === undefined || (!user && canEnter === undefined)) {
    return <main className="welcome-screen"><p role="status">{t('accountLoading')}</p></main>;
  }

  if (user && verifiedUid !== user.uid) {
    return <EmailVerificationScreen user={user} onVerified={() => {
      setVerifiedUid(user.uid);
      rememberEntry();
      setCanEnter(true);
    }} />;
  }

  if (canEnter || user) return <AppContent user={user} signOutGuard={signOutGuard} />;

  return <WelcomeScreen onContinue={() => {
    acceptWelcome();
    rememberEntry();
    setCanEnter(true);
  }} />;
}

export function App() {
  return (
    <LanguageProvider>
      <Suspense fallback={null}>
        <AppEntry />
      </Suspense>
    </LanguageProvider>
  );
}

export default App;
