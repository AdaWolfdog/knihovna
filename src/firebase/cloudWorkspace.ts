import Dexie, { type Transaction } from 'dexie';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { LibraryDatabase } from '../db/db';
import {
  changeMembership, createCloudLibrary, deleteCloudLibrary, getCloudLibrary, loadArchive,
  normalizeEmail, RevisionConflict, saveArchives, watchLibrary, watchMembers,
  type CloudLibrary, type LibraryRole,
} from './cloudLibrary';
import type { DatabaseScope, LibraryManagement } from '../db/DatabaseContext';
import { readLibraryArchive, type LibraryArchive } from './libraryArchive';
import { WorkspaceKeys } from './workspaceArchive';

export type SyncStatus = 'loading' | 'ready' | 'saving' | 'failed' | 'conflict';

export interface CloudSession extends DatabaseScope {
  id: string;
  close: () => void;
  hasChanges: () => boolean;
  retry: () => void;
  reload: () => Promise<void>;
}

export interface WorkspaceLibrary { library: CloudLibrary; role: LibraryRole }

interface LibraryState {
  role: LibraryRole;
  latest: CloudLibrary;
  localId?: number;
  revision?: string | null;
  base?: string;
  stop?: () => void;
  refreshing?: boolean;
}

const byId = <T extends { id?: number }>(a: T, b: T) => a.id! - b.id!;
const serialized = (archive: LibraryArchive) => JSON.stringify({
  library: archive.library,
  rooms: [...archive.rooms].sort(byId),
  shelves: [...archive.shelves].sort(byId),
  books: [...archive.books].sort(byId),
});

export function createCloudWorkspace(
  uid: string, onStatus: (status: SyncStatus) => void, onUnavailable: () => void, ownEmail = '',
): CloudSession & { setLibraries: (libraries: WorkspaceLibrary[]) => void } {
  const db = new LibraryDatabase('CloudWorkspace', { indexedDB: new IDBFactory(), IDBKeyRange });
  const tables = [db.libraries, db.rooms, db.shelves, db.books];
  const states = new Map<string, LibraryState>();
  const roles = new Map<number, LibraryRole>();
  const keys = new WorkspaceKeys();
  const internal = new WeakSet<Transaction>();
  const observed = new WeakSet<Transaction>();
  let dirty = false;
  let working = false;
  let blocked = false;
  let reloading = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout>;

  const canEdit = (libraryId?: number) => !reloading && libraryId !== undefined
    && ['owner', 'editor'].includes(roles.get(libraryId) ?? '');

  async function replace(id: number, archive?: LibraryArchive, apply?: () => boolean) {
    return db.transaction('rw', tables, async () => {
      if (closed || (apply && !apply())) return false;
      internal.add(Dexie.currentTransaction!);
      await db.libraries.delete(id);
      await db.rooms.where('libraryId').equals(id).delete();
      await db.shelves.where('libraryId').equals(id).delete();
      await db.books.where('libraryId').equals(id).delete();
      if (archive) {
        await db.libraries.add(archive.library);
        await db.rooms.bulkAdd(archive.rooms);
        await db.shelves.bulkAdd(archive.shelves);
        await db.books.bulkAdd(archive.books);
      }
      return true;
    });
  }

  async function load(id: string, state: LibraryState, force = false) {
    const requested = state.latest.revision;
    let head = state.latest;
    let archive: LibraryArchive;
    try {
      archive = await loadArchive(head);
    } catch (error) {
      const newer = await getCloudLibrary(id);
      if (newer.revision === head.revision) throw error;
      head = newer;
      archive = await loadArchive(head);
    }

    const mapped = keys.read(id, archive);
    const localId = mapped.archive.library.id!;
    const stillCurrent = () => states.get(id) === state && (force || !dirty)
      && (state.latest.revision === head.revision || state.latest.revision === requested);
    if (!await replace(localId, mapped.archive, () => {
      if (!stillCurrent()) return false;
      state.localId ??= localId;
      return true;
    }) || states.get(id) !== state) return;
    mapped.commit();
    state.localId = localId;
    state.revision = head.revision;
    state.latest = head;
    state.base = serialized(mapped.archive);
    state.refreshing = false;
    roles.set(localId, state.role);
  }

  async function save() {
    const changed = await db.transaction('r', tables, async () => {
      const writes = [];
      for (const [id, state] of states) {
        if (!state.localId || state.role === 'reader' || state.refreshing) continue;
        const archive = await readLibraryArchive(db, state.localId);
        const base = serialized(archive);
        if (base !== state.base) writes.push({ id, state, base, mapped: keys.write(id, archive) });
      }
      return writes;
    });
    if (!changed.length || closed) return;

    const revisions = await saveArchives(uid, changed.map(({ id, state, mapped }) => ({
      id, previous: state.revision!, archive: mapped.archive,
    })));
    changed.forEach(({ id, state, base, mapped }, index) => {
      if (states.get(id) !== state) return;
      mapped.commit();
      state.base = base;
      state.revision = revisions[index];
    });
    await Promise.all(changed.map(async ({ id, state }) => {
      if (states.get(id) !== state) return;
      state.latest = await getCloudLibrary(id);
    }));
  }

  async function flush() {
    if (closed || working || blocked) return;
    working = true;
    try {
      while (!closed) {
        if (dirty) {
          onStatus('saving');
          dirty = false;
          await save();
          continue;
        }

        const stale = [...states].find(([, state]) => state.refreshing || state.revision !== state.latest.revision);
        if (!stale) break;
        onStatus('loading');
        await load(...stale);
      }
      if (!closed) onStatus('ready');
    } catch (error) {
      if (!closed) {
        dirty = true;
        blocked = true;
        onStatus(error instanceof RevisionConflict ? 'conflict' : 'failed');
      }
    } finally {
      working = false;
    }
  }

  function changed(tx: Transaction, from: number, to = from) {
    if (internal.has(tx)) return;
    if (closed || !canEdit(from) || !canEdit(to)) throw new Error('Library is read-only');
    if (observed.has(tx)) return;
    observed.add(tx);
    tx.on('complete', () => {
      if (closed) return;
      dirty = true;
      if (blocked) return;
      onStatus('saving');
      clearTimeout(timer);
      timer = setTimeout(() => { void flush(); }, 200);
    });
  }

  db.libraries.hook('creating', (_key, _row, tx) => {
    if (!internal.has(tx)) throw new Error('Create account libraries in the account menu');
  });
  db.libraries.hook('updating', (_updates, id, _row, tx) => changed(tx, id));
  db.libraries.hook('deleting', (_id, _row, tx) => {
    if (!internal.has(tx)) throw new Error('Delete account libraries in the account menu');
  });
  for (const table of [db.rooms, db.shelves, db.books]) {
    table.hook('creating', (_key, row, tx) => changed(tx, row.libraryId));
    table.hook('updating', (updates, _key, row, tx) =>
      changed(tx, row.libraryId, 'libraryId' in updates ? Number(updates.libraryId) : row.libraryId));
    table.hook('deleting', (_key, row, tx) => changed(tx, row.libraryId));
  }

  function forget(id: string, state: LibraryState) {
    states.delete(id);
    state.stop?.();
    if (state.localId !== undefined) {
      roles.delete(state.localId);
      void replace(state.localId).catch(onUnavailable);
    }
  }

  function ownedState(id: number) {
    const state = [...states.values()].find((entry) => entry.localId === id);
    if (closed || state?.role !== 'owner') throw new Error('Only the library owner may manage access');
    return state;
  }

  const libraryManagement: LibraryManagement = {
    owns: (id) => id !== undefined && roles.get(id) === 'owner',
    create: (name, color) => createCloudLibrary(uid, name, color),
    remove: async (id) => {
      const state = ownedState(id);
      if (dirty || working || blocked) throw new Error('Library changes are still pending');
      await deleteCloudLibrary(state.latest);
    },
    watch: (id, onChange, onError) => {
      try {
        return watchMembers(ownedState(id).latest.id, onChange, onError);
      } catch {
        onError();
        return () => {};
      }
    },
    share: async (id, emails, role) => {
      const recipients = [...new Set(emails.map(normalizeEmail))];
      if (recipients.includes(normalizeEmail(ownEmail))) throw new Error('Cannot share a library with its owner');
      const target = ownedState(id).latest.id;
      await Promise.all(recipients.map((email) => changeMembership(target, email, role)));
    },
  };

  return {
    id: 'account:' + uid,
    db, cloud: true, canEdit, libraryManagement,
    setLibraries(libraries) {
      const ids = new Set(libraries.map(({ library }) => library.id));
      for (const [id, state] of states) {
        if (!ids.has(id)) forget(id, state);
      }
      for (const { library, role } of libraries) {
        const state = states.get(library.id);
        if (state) {
          if (state.localId !== undefined) roles.set(state.localId, role);
          if (role === 'reader' && state.role !== 'reader') state.refreshing = true;
          state.role = role;
          continue;
        }
        const next: LibraryState = { latest: library, role };
        states.set(library.id, next);
        next.stop = watchLibrary(library.id, (head) => {
          if (states.get(library.id) !== next) return;
          next.latest = head;
          void flush();
        }, () => {
          if (states.get(library.id) !== next) return;
          forget(library.id, next);
          onUnavailable();
        });
      }
      void flush();
    },
    hasChanges: () => dirty || working,
    retry: () => { blocked = false; void flush(); },
    reload: async () => {
      if (closed || working) return;
      working = true;
      reloading = true;
      onStatus('loading');
      try {
        for (const [id, state] of states) {
          state.latest = await getCloudLibrary(id);
          await load(id, state, true);
        }
        dirty = false;
        blocked = false;
        if (!closed) onStatus('ready');
      } catch (error) {
        blocked = true;
        if (!closed) onStatus('failed');
        throw error;
      } finally {
        reloading = false;
        working = false;
        if (!blocked) void flush();
      }
    },
    close: () => {
      closed = true;
      clearTimeout(timer);
      for (const { stop } of states.values()) stop?.();
      states.clear();
      roles.clear();
      db.close();
    },
  };
}
