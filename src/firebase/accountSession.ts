const SESSION_KEY = 'knihovnik_account_session';
const WELCOME_KEY = 'knihovnik_welcome_after_timeout';
export const INACTIVITY_LIMIT = 2 * 60 * 60 * 1000;
const RETRY_DELAY = 5_000;

interface Session {
  uid: string;
  remember: boolean;
  activity: number;
}

let memorySession: Session | undefined;
let memoryWelcome = false;

function readSession(uid: string): Session | undefined {
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as Session | null;
    return saved?.uid === uid && typeof saved.remember === 'boolean' && Number.isFinite(saved.activity)
      ? saved : undefined;
  } catch {
    return memorySession?.uid === uid ? memorySession : undefined;
  }
}

function writeSession(session: Session) {
  memorySession = session;
  try { localStorage.setItem(SESSION_KEY, JSON.stringify(session)); } catch { /* In-memory fallback. */ }
}

export function needsWelcome() {
  try { return localStorage.getItem(WELCOME_KEY) === '1'; } catch { return memoryWelcome; }
}

function setWelcome(required: boolean) {
  memoryWelcome = required;
  try {
    if (required) localStorage.setItem(WELCOME_KEY, '1');
    else localStorage.removeItem(WELCOME_KEY);
  } catch { /* In-memory fallback. */ }
}

export function acceptWelcome() {
  setWelcome(false);
}

export function showWelcomeAfterAccountDeletion() {
  setWelcome(true);
}

export function clearAccountSession(uid: string) {
  if (memorySession?.uid === uid) memorySession = undefined;
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_KEY) ?? 'null') as Session | null;
    if (saved?.uid === uid) localStorage.removeItem(SESSION_KEY);
  } catch {
    // The in-memory session is already cleared when storage is unavailable.
  }
}

export function beginAccountSession(uid: string, remember: boolean) {
  writeSession({ uid, remember, activity: Date.now() });
  acceptWelcome();
}

export function monitorAccountSession(
  uid: string, canExpire: () => boolean, signOut: () => Promise<void>, onReady: () => void,
) {
  // Existing authenticated users start a timed session when they first open this version.
  if (!readSession(uid)) writeSession({ uid, remember: false, activity: Date.now() });
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expiring = false;
  let stopped = false;

  function check() {
    clearTimeout(timer);
    if (expiring || stopped) return;
    const session = readSession(uid);
    if (!session || session.remember) return;
    const remaining = session.activity + INACTIVITY_LIMIT - Date.now();
    if (remaining > 0) {
      timer = setTimeout(check, remaining);
    } else if (!canExpire()) {
      timer = setTimeout(check, RETRY_DELAY);
    } else {
      expiring = true;
      setWelcome(true);
      void signOut().catch(() => {
        if (stopped) return;
        expiring = false;
        timer = setTimeout(check, RETRY_DELAY);
      });
    }
  }

  function activity() {
    const session = readSession(uid);
    if (expiring || !session || session.remember) return;
    const now = Date.now();
    if (now - session.activity >= INACTIVITY_LIMIT) {
      check();
    } else if (now - session.activity >= 1_000) {
      writeSession({ ...session, activity: now });
      check();
    }
  }

  function storage(event: StorageEvent) {
    if (event.key === SESSION_KEY) check();
  }

  const events = ['pointerdown', 'keydown', 'input', 'scroll'] as const;
  for (const event of events) document.addEventListener(event, activity, { capture: true, passive: true });
  document.addEventListener('visibilitychange', check);
  window.addEventListener('pageshow', check);
  window.addEventListener('focus', check);
  window.addEventListener('storage', storage);
  check();
  if (!expiring) onReady();

  return () => {
    stopped = true;
    clearTimeout(timer);
    for (const event of events) document.removeEventListener(event, activity, true);
    document.removeEventListener('visibilitychange', check);
    window.removeEventListener('pageshow', check);
    window.removeEventListener('focus', check);
    window.removeEventListener('storage', storage);
  };
}
