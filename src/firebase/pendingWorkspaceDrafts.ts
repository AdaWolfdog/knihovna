import type { LibraryArchive } from './libraryArchive';

const DATABASE_NAME = 'iknihovna-cloud-pending-drafts';
const DATABASE_VERSION = 2;
const STORE_NAME = 'drafts';
const ACTOR_STORE_NAME = 'actors';
const ACTOR_LEASE_MS = 60_000;

export interface PendingWorkspaceDraft {
  key: string;
  uid: string;
  libraryId: string;
  actorId: string;
  version: string;
  baseRevision: string | null;
  archive: LibraryArchive;
  updatedAt: number;
}

interface DraftActor { key: string; uid: string; actorId: string; activeAt: number; active: boolean }

const memoryDrafts = new Map<string, PendingWorkspaceDraft>();
let databasePromise: Promise<IDBDatabase | null> | undefined;

function makeId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function keyFor(uid: string, libraryId: string, actorId: string) {
  return JSON.stringify([uid, libraryId, actorId]);
}

function actorKey(uid: string, actorId: string) {
  return JSON.stringify([uid, actorId]);
}

function openDatabase(): Promise<IDBDatabase | null> {
  if (databasePromise) return databasePromise;
  if (!globalThis.indexedDB) return Promise.resolve(null);

  const opened = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(STORE_NAME)) {
        const store = database.createObjectStore(STORE_NAME, { keyPath: 'key' });
        store.createIndex('uid', 'uid');
      }
      if (!database.objectStoreNames.contains(ACTOR_STORE_NAME)) {
        database.createObjectStore(ACTOR_STORE_NAME, { keyPath: 'key' });
      }
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => request.result.close();
      resolve(request.result);
    };
    request.onerror = () => reject(request.error ?? new Error('Could not open pending draft storage'));
    request.onblocked = () => reject(new Error('Pending draft storage upgrade is blocked'));
  }).catch((error) => {
    databasePromise = undefined;
    throw error;
  });
  databasePromise = opened;
  return opened;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('Pending draft storage request failed'));
  });
}

export async function readPendingWorkspaceDrafts(uid: string, libraryId: string) {
  const database = await openDatabase();
  if (!database) {
    return [...memoryDrafts.values()].filter((draft) => draft.uid === uid && draft.libraryId === libraryId);
  }
  const transaction = database.transaction(STORE_NAME, 'readonly');
  const request = transaction.objectStore(STORE_NAME).index('uid').getAll(uid) as IDBRequest<PendingWorkspaceDraft[]>;
  return (await requestResult(request)).filter((draft) => draft.libraryId === libraryId);
}

export async function savePendingWorkspaceDraft(
  uid: string,
  libraryId: string,
  actorId: string,
  baseRevision: string | null,
  archive: LibraryArchive,
) {
  const key = keyFor(uid, libraryId, actorId);
  const database = await openDatabase();
  const draft: PendingWorkspaceDraft = {
    key, uid, libraryId, actorId, version: makeId(), baseRevision, archive,
    updatedAt: Date.now(),
  };
  if (database) {
    const transaction = database.transaction(STORE_NAME, 'readwrite');
    transaction.objectStore(STORE_NAME).put(draft);
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error ?? new Error('Could not save pending draft'));
      transaction.onabort = () => reject(transaction.error ?? new Error('Could not save pending draft'));
    });
  } else {
    memoryDrafts.set(key, draft);
  }
  return draft;
}

export async function updateDraftActor(uid: string, actorId: string, active = true) {
  const database = await openDatabase();
  if (!database) return;
  const transaction = database.transaction(ACTOR_STORE_NAME, 'readwrite');
  transaction.objectStore(ACTOR_STORE_NAME).put({
    key: actorKey(uid, actorId), uid, actorId, activeAt: Date.now(), active,
  } satisfies DraftActor);
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Could not update draft actor'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Could not update draft actor'));
  });
}

export async function isDraftActorActive(uid: string, actorId: string) {
  const database = await openDatabase();
  if (!database) return false;
  const actor = await requestResult(database.transaction(ACTOR_STORE_NAME, 'readonly')
    .objectStore(ACTOR_STORE_NAME).get(actorKey(uid, actorId)) as IDBRequest<DraftActor | undefined>);
  return Boolean(actor?.active && Date.now() - actor.activeAt < ACTOR_LEASE_MS);
}

export async function deletePendingWorkspaceDraftIfUnchanged(draft: PendingWorkspaceDraft, requesterActorId?: string) {
  const database = await openDatabase();
  if (!database) {
    if (memoryDrafts.get(draft.key)?.version === draft.version) memoryDrafts.delete(draft.key);
    return;
  }
  const transaction = database.transaction([STORE_NAME, ACTOR_STORE_NAME], 'readwrite');
  const store = transaction.objectStore(STORE_NAME);
  const [current, actor] = await Promise.all([
    requestResult(store.get(draft.key) as IDBRequest<PendingWorkspaceDraft | undefined>),
    requestResult(transaction.objectStore(ACTOR_STORE_NAME).get(actorKey(draft.uid, draft.actorId)) as IDBRequest<DraftActor | undefined>),
  ]);
  const actorIsActive = Boolean(actor?.active && Date.now() - actor.activeAt < ACTOR_LEASE_MS);
  if (current?.version === draft.version && (draft.actorId === requesterActorId || !actorIsActive)) {
    store.delete(draft.key);
  }
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Could not clear saved pending draft'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Could not clear saved pending draft'));
  });
}

export async function clearPendingWorkspaceDraftsForAccount(uid: string) {
  const database = await openDatabase();
  if (!database) {
    for (const [key, draft] of memoryDrafts) if (draft.uid === uid) memoryDrafts.delete(key);
    return;
  }
  const transaction = database.transaction([STORE_NAME, ACTOR_STORE_NAME], 'readwrite');
  const index = transaction.objectStore(STORE_NAME).index('uid');
  const request = index.openKeyCursor(IDBKeyRange.only(uid));
  request.onsuccess = () => {
    const cursor = request.result;
    if (!cursor) return;
    transaction.objectStore(STORE_NAME).delete(cursor.primaryKey);
    cursor.continue();
  };
  const actorRequest = transaction.objectStore(ACTOR_STORE_NAME).openCursor();
  actorRequest.onsuccess = () => {
    const cursor = actorRequest.result;
    if (!cursor) return;
    if ((cursor.value as DraftActor).uid === uid) cursor.delete();
    cursor.continue();
  };
  await new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error('Could not clear account drafts'));
    transaction.onabort = () => reject(transaction.error ?? new Error('Could not clear account drafts'));
  });
}

export async function readAccountPendingDrafts(uid: string) {
  const database = await openDatabase();
  if (!database) return [...memoryDrafts.values()].filter((draft) => draft.uid === uid);
  const transaction = database.transaction(STORE_NAME, 'readonly');
  return requestResult(transaction.objectStore(STORE_NAME).index('uid').getAll(uid) as IDBRequest<PendingWorkspaceDraft[]>);
}

export function createDraftActorId() {
  return makeId();
}
