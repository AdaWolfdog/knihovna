import Dexie, { type Transaction } from 'dexie';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { LibraryDatabase } from '../db/db';
import {
  changeMembership, createCloudLibrary, deleteCloudLibrary, getCloudLibrary,
  LibraryCleanupPending, loadArchiveVersion, normalizeEmail, RevisionConflict, saveArchives, watchLibrary, watchMembers,
  type CloudLibrary, type LibraryRole,
} from './cloudLibrary';
import type { DatabaseScope, LibraryManagement } from '../db/DatabaseContext';
import { readLibraryArchive, type LibraryArchive } from './libraryArchive';
import { WorkspaceKeys, type CloudShelfReference } from './workspaceArchive';
import {
  createDraftActorId, deletePendingWorkspaceDraftIfUnchanged,
  isDraftActorActive, readAccountPendingDrafts, readPendingWorkspaceDrafts, savePendingWorkspaceDraft,
  type PendingWorkspaceDraft, updateDraftActor,
} from './pendingWorkspaceDrafts';

export { clearPendingWorkspaceDraftsForAccount as clearAccountPendingDrafts } from './pendingWorkspaceDrafts';

export type SyncStatus = 'loading' | 'ready' | 'saving' | 'failed' | 'conflict';

export interface CloudSession extends DatabaseScope {
  id: string;
  close: () => void;
  shelfReference: (localId: number) => CloudShelfReference | undefined;
  shelfLocalId: (reference: CloudShelfReference) => number | undefined;
  hasChanges: () => boolean;
  hasRecoveredData: () => boolean;
  retry: () => void;
  reload: () => Promise<void>;
  readPendingDrafts: () => Promise<PendingWorkspaceDraft[]>;
}

export interface WorkspaceLibrary { library: CloudLibrary; role: LibraryRole }

interface LibraryState {
  role: LibraryRole;
  latest: CloudLibrary;
  localId?: number;
  revision?: string | null;
  base?: string;
  recovered?: boolean;
  pendingConflict?: boolean;
  pendingSources?: PendingWorkspaceDraft[];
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
  const actorId = createDraftActorId();
  const internal = new WeakSet<Transaction>();
  const observed = new WeakSet<Transaction>();
  let dirty = false;
  let working = false;
  let blocked = false;
  let reloading = false;
  let closed = false;
  let timer: ReturnType<typeof setTimeout>;
  let draftWriteQueue: Promise<void> = Promise.resolve();
  const actorHeartbeat = setInterval(() => {
    void updateDraftActor(uid, actorId).catch((error) => console.error('Could not refresh pending draft lease:', error));
  }, 20_000);
  void updateDraftActor(uid, actorId).catch((error) => console.error('Could not start pending draft lease:', error));

  const canEdit = (libraryId?: number) => !reloading && libraryId !== undefined
    && ['owner', 'editor'].includes(roles.get(libraryId) ?? '')
    && ![...states.values()].some((state) => state.localId === libraryId && (state.recovered || state.pendingConflict));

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

  async function load(id: string, state: LibraryState, force = false, ignorePending = false) {
    const requested = state.latest.revision;
    let head = state.latest;
    let archive: LibraryArchive;
    let recovered = false;
    try {
      const loaded = await loadArchiveVersion(head);
      archive = loaded.archive;
      recovered = loaded.recovered;
    } catch (error) {
      const newer = await getCloudLibrary(id);
      if (newer.revision === head.revision) throw error;
      head = newer;
      const loaded = await loadArchiveVersion(head);
      archive = loaded.archive;
      recovered = loaded.recovered;
    }

    const mapped = keys.read(id, archive);
    mapped.commit();
    const pendingDrafts = ignorePending || state.role === 'reader' || recovered
      ? [] : await readPendingWorkspaceDrafts(uid, id);
    const activeDrafts = await Promise.all(pendingDrafts.map((draft) => isDraftActorActive(uid, draft.actorId)));
    const activeFromAnotherTab = pendingDrafts.some((draft, index) => activeDrafts[index] && draft.actorId !== actorId);
    const candidates = pendingDrafts.filter((draft, index) => !activeDrafts[index] || draft.actorId === actorId);
    const eligibleDrafts = candidates.filter((draft) => draft.baseRevision === head.revision);
    const staleDrafts = candidates.filter((draft) => draft.baseRevision !== head.revision);
    const fingerprint = (draft: PendingWorkspaceDraft) => serialized(draft.archive);
    const uniqueDrafts = [...new Map(eligibleDrafts.map((draft) => [fingerprint(draft), draft])).values()];
    const restoreDraft = !recovered && !activeFromAnotherTab && staleDrafts.length === 0 && uniqueDrafts.length === 1
      ? uniqueDrafts[0] : undefined;
    const draftConflict = !recovered && pendingDrafts.length > 0 && (activeFromAnotherTab || !restoreDraft);
    const restored = restoreDraft ? keys.read(id, restoreDraft.archive) : undefined;
    const selected = restored ?? mapped;
    const localId = selected.archive.library.id!;
    const stillCurrent = () => states.get(id) === state && (force || !dirty)
      && (state.latest.revision === head.revision || state.latest.revision === requested);
    if (!await replace(localId, selected.archive, () => {
      if (!stillCurrent()) return false;
      state.localId ??= localId;
      return true;
    }) || states.get(id) !== state) return;
    selected.commit();
    state.localId = localId;
    state.recovered = recovered;
    state.pendingConflict = draftConflict;
    state.pendingSources = restoreDraft
      ? eligibleDrafts.filter((draft) => fingerprint(draft) === fingerprint(restoreDraft)) : [];
    state.revision = head.revision;
    state.latest = head;
    state.base = serialized(mapped.archive);
    state.refreshing = false;
    roles.set(localId, state.role);
    if (draftConflict) {
      blocked = true;
    } else if (restoreDraft) {
      dirty = true;
    }
  }

  async function save() {
    const changed = await db.transaction('r', tables, async () => {
      const writes = [];
      for (const [id, state] of states) {
        if (!state.localId || state.role === 'reader' || state.refreshing || state.recovered) continue;
        const archive = await readLibraryArchive(db, state.localId);
        const base = serialized(archive);
        if (base !== state.base) writes.push({ id, state, base, previous: state.revision ?? null, mapped: keys.write(id, archive) });
      }
      return writes;
    });
    if (!changed.length || closed) return;

    const drafts = await queueDraftWrites(changed);
    const sourceDrafts = changed.map(({ state }) => state.pendingSources ?? []);

    const revisions = await saveArchives(uid, changed.map(({ id, previous, mapped }) => ({
      id, previous, archive: mapped.archive,
    })));
    changed.forEach(({ id, state, base, mapped }, index) => {
      if (states.get(id) !== state) return;
      mapped.commit();
      state.base = base;
      state.revision = revisions[index];
      state.pendingConflict = false;
      state.pendingSources = [];
    });
    await Promise.all(drafts.flatMap((draft, index) => [
      deletePendingWorkspaceDraftIfUnchanged(draft, actorId),
      ...sourceDrafts[index].map((source) => deletePendingWorkspaceDraftIfUnchanged(source, actorId)),
    ]));
    await Promise.all(changed.map(async ({ id, state }) => {
      if (states.get(id) !== state) return;
      state.latest = await getCloudLibrary(id);
    }));
  }

  function queueDraftWrites(changes: Array<{ id: string; previous: string | null; mapped: { archive: LibraryArchive } }>) {
    const write = draftWriteQueue.then(() => Promise.all(changes.map(({ id, previous, mapped }) =>
      savePendingWorkspaceDraft(uid, id, actorId, previous, mapped.archive))));
    draftWriteQueue = write.then(() => undefined).catch((error) => {
      console.error('Could not persist pending cloud changes:', error);
    });
    return write;
  }

  async function persistUnsyncedSnapshots() {
    const changes = await db.transaction('r', tables, async () => {
      const writes = [];
      for (const [id, state] of states) {
        if (!state.localId || state.role === 'reader' || state.refreshing || state.recovered || state.pendingConflict) continue;
        const archive = await readLibraryArchive(db, state.localId);
        if (serialized(archive) !== state.base) {
          writes.push({ id, previous: state.revision ?? null, mapped: keys.write(id, archive) });
        }
      }
      return writes;
    });
    await queueDraftWrites(changes);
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
      if (!closed) {
        const hasConflict = [...states.values()].some((state) => state.pendingConflict);
        const hasRecovered = [...states.values()].some((state) => state.recovered);
        blocked ||= hasConflict;
        onStatus(hasConflict ? 'conflict' : hasRecovered ? 'failed' : 'ready');
      }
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
      void persistUnsyncedSnapshots().catch((error) => {
        console.error('Could not persist pending cloud changes:', error);
      });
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
      try {
        await deleteCloudLibrary(state.latest);
      } catch (error) {
        if (error instanceof LibraryCleanupPending) return 'cleanupPending';
        throw error;
      }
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
    shelfReference: (localId) => keys.shelfReference(localId),
    shelfLocalId: (reference) => keys.shelfLocalId(reference),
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
    hasRecoveredData: () => [...states.values()].some((state) => state.recovered),
    readPendingDrafts: () => readAccountPendingDrafts(uid),
    retry: () => {
      for (const state of states.values()) {
        if (state.pendingConflict) state.refreshing = true;
      }
      blocked = false;
      void flush();
    },
    reload: async () => {
      if (closed || working) return;
      working = true;
      reloading = true;
      onStatus('loading');
      try {
        await draftWriteQueue;
        const draftsToDiscard = (await Promise.all([...states.keys()].map((id) => readPendingWorkspaceDrafts(uid, id))))
          .flat();
        for (const [id, state] of states) {
          state.latest = await getCloudLibrary(id);
          await load(id, state, true, true);
        }
        await Promise.all(draftsToDiscard.filter((draft) => !states.get(draft.libraryId)?.recovered).map((draft) =>
          deletePendingWorkspaceDraftIfUnchanged(draft, actorId).catch(() => undefined)));
        dirty = [...states.values()].some((state) => Boolean(state.pendingSources?.length));
        blocked = [...states.values()].some((state) => state.pendingConflict);
        if (!closed) {
          const hasRecovered = [...states.values()].some((state) => state.recovered);
          onStatus(blocked ? 'conflict' : hasRecovered ? 'failed' : 'ready');
        }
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
      clearInterval(actorHeartbeat);
      void updateDraftActor(uid, actorId, false).catch((error) => console.error('Could not close pending draft lease:', error));
      for (const { stop } of states.values()) stop?.();
      states.clear();
      roles.clear();
      db.close();
    },
  };
}
