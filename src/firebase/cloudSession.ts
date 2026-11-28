import Dexie, { type Transaction } from 'dexie';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { LibraryDatabase } from '../db/db';
import { type DatabaseScope } from '../db/DatabaseContext';
import { getCloudLibrary, loadArchive, RevisionConflict, saveArchive, watchLibrary, type CloudLibrary, type LibraryRole } from './cloudLibrary';
import { readLibraryArchive, type LibraryArchive } from './libraryArchive';

export type SyncStatus = 'ready' | 'saving' | 'failed' | 'conflict';
export interface CloudSession extends DatabaseScope {
  id: string;
  close: () => void;
  hasChanges: () => boolean;
  retry: () => void;
  reload: () => Promise<void>;
}

export async function openCloudSession(
  library: CloudLibrary,
  role: LibraryRole,
  uid: string,
  onStatus: (value: SyncStatus) => void,
  onUnavailable: () => void,
  onLibrary: (value: CloudLibrary) => void,
): Promise<CloudSession> {
  const data = await loadArchive(library);
  const database = new LibraryDatabase('CloudLibrary', {
    indexedDB: new IDBFactory(),
    IDBKeyRange,
  });
  const readOnly = role === 'reader';
  const libraryId = data.library.id!;
  const tables = [database.libraries, database.rooms, database.shelves, database.books];
  const restored = new WeakSet<Transaction>();
  let base = JSON.stringify(data);
  let latest = library;
  let savedRevision = library.revision;
  let dirty = false;
  let working = false;
  let closed = false;
  let blocked = false;
  let timer: ReturnType<typeof setTimeout>;
  const observed = new WeakSet<Transaction>();

  async function writeLocal(archive: LibraryArchive, guard?: () => boolean) {
    return database.transaction('rw', tables, async () => {
      if (closed || (guard && !guard())) return false;
      restored.add(Dexie.currentTransaction!);
      await Promise.all(tables.map((table) => table.clear()));
      await database.libraries.add(archive.library);
      await database.rooms.bulkAdd(archive.rooms);
      await database.shelves.bulkAdd(archive.shelves);
      await database.books.bulkAdd(archive.books);
      return true;
    });
  }

  async function flush() {
    if (closed || working || blocked) return;
    working = true;
    try {
      while (!closed) {
        if (dirty) {
          onStatus('saving');
          dirty = false;
          const current = await readLibraryArchive(database, libraryId);
          const serialized = JSON.stringify(current);
          if (serialized !== base) {
            savedRevision = await saveArchive(library.id, uid, savedRevision, current);
            base = serialized;
            // The subscription can still be delivering our own write. Never reload that older snapshot.
            if (latest.revision !== savedRevision) latest = await getCloudLibrary(library.id);
          }
          continue;
        }
        if (latest.revision !== savedRevision) {
          const remote = latest;
          let archive: LibraryArchive;
          try {
            archive = await loadArchive(remote);
          } catch (error) {
            // The previous revision may be retired while it is being read.
            const newest = await getCloudLibrary(library.id);
            if (newest.revision === remote.revision) throw error;
            if (!closed) latest = newest;
            continue;
          }
          if (dirty || latest.revision !== remote.revision) continue;
          if (await writeLocal(archive, () => !dirty && latest.revision === remote.revision)) {
            savedRevision = remote.revision;
            base = JSON.stringify(archive);
          }
          continue;
        }
        break;
      }
      if (!closed) onStatus('ready');
    } catch (error) {
      if (!closed) {
        if (!readOnly) dirty = true;
        blocked = true;
        onStatus(error instanceof RevisionConflict ? 'conflict' : 'failed');
      }
    } finally {
      working = false;
    }
  }

  function changed(transaction: Transaction) {
    if (restored.has(transaction)) return;
    if (closed || readOnly) throw new Error('Library is read-only');
    if (observed.has(transaction)) return;
    observed.add(transaction);
    transaction.on('complete', () => {
      if (closed) return;
      dirty = true;
      if (blocked) return;
      onStatus('saving');
      clearTimeout(timer);
      timer = setTimeout(() => { void flush(); }, 200);
    });
  }

  try {
    await writeLocal(data);
    for (const table of tables) {
      table.hook('creating', (_key, _row, tx) => changed(tx));
      table.hook('updating', (_changes, _key, _row, tx) => changed(tx));
      table.hook('deleting', (_key, _row, tx) => changed(tx));
    }
  } catch (error) {
    database.close();
    throw error;
  }

  const unsubscribe = watchLibrary(library.id, (current) => {
    latest = current;
    onLibrary(current);
    if (savedRevision !== current.revision) void flush();
  }, onUnavailable);

  return {
    id: library.id, db: database, cloud: true, readOnly,
    hasChanges: () => dirty || working,
    retry: () => { blocked = false; void flush(); },
    reload: async () => {
      if (working || closed) return;
      working = true;
      onStatus('saving');
      try {
        const next = await getCloudLibrary(library.id);
        const archive = await loadArchive(next);
        await writeLocal(archive);
        latest = next;
        savedRevision = next.revision;
        base = JSON.stringify(archive);
        dirty = false;
        blocked = false;
        if (!closed) onStatus('ready');
      } catch (error) {
        blocked = true;
        if (!closed) onStatus('failed');
        throw error;
      } finally {
        working = false;
      }
    },
    close: () => {
      closed = true;
      clearTimeout(timer);
      unsubscribe();
      database.close();
    },
  };
}
