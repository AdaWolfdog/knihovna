import {
  collection, doc, getDocFromServer, getDocsFromServer, getFirestore, onSnapshot,
  query, runTransaction, updateDoc, where, writeBatch, type DocumentReference,
} from 'firebase/firestore';
import { app } from './auth';
import { decodeArchive, splitArchive, type LibraryArchive } from './libraryArchive';

export type ShareRole = 'editor' | 'reader';
export type LibraryRole = 'owner' | ShareRole;
export interface CloudLibrary {
  id: string;
  ownerUid: string;
  name: string;
  revision: string | null;
  previousRevision?: string | null;
  deleted: boolean;
}
export interface Membership { email: string; role: ShareRole }
export class RevisionConflict extends Error {}
export class LibraryCleanupPending extends Error {}

const firestore = getFirestore(app);
const libraries = collection(firestore, 'cloudLibraries');
const libraryDoc = (id: string) => doc(libraries, id);
const mailbox = (email: string) => collection(firestore, 'libraryMailboxes', email, 'memberships');
const members = (id: string) => collection(libraryDoc(id), 'members');
const revisions = (id: string) => collection(libraryDoc(id), 'revisions');
const chunks = (revision: DocumentReference) => collection(revision, 'chunks');
const groupSize = 10;
const activeCleanups = new Map<string, Promise<void>>();

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export function watchOwnedLibraries(uid: string, onChange: (value: CloudLibrary[]) => void, onError: () => void) {
  const completed = new Set<string>();
  let deletedIds: string[] = [];
  let active = true;
  let cleaning = false;
  let retryDelay = 2000;
  let timer: ReturnType<typeof setTimeout> | undefined;

  async function resumeCleanup() {
    if (!active || cleaning || timer !== undefined) return;
    cleaning = true;
    let failed = false;
    try {
      for (const id of deletedIds) {
        if (!active) break;
        if (completed.has(id)) continue;
        try {
          await cleanDeletedLibrary(id);
          completed.add(id);
        } catch {
          failed = true;
        }
      }
    } finally {
      cleaning = false;
      if (active && deletedIds.some((id) => !completed.has(id))) {
        timer = setTimeout(() => {
          timer = undefined;
          void resumeCleanup();
        }, failed ? retryDelay : 0);
        retryDelay = failed ? Math.min(retryDelay * 2, 60_000) : 2000;
      }
    }
  }

  const stop = onSnapshot(query(libraries, where('ownerUid', '==', uid)), { includeMetadataChanges: true }, (snapshot) => {
    if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
    const owned = snapshot.docs.map((item) => ({ ...item.data(), id: item.id }) as CloudLibrary);
    onChange(owned.filter((item) => !item.deleted && item.revision !== null));
    deletedIds = owned.filter((item) => item.deleted).map((item) => item.id);
    void resumeCleanup();
  }, onError);
  return () => {
    active = false;
    clearTimeout(timer);
    stop();
  };
}

export function watchShares(email: string, onChange: (value: { id: string; role: ShareRole }[]) => void, onError: () => void) {
  return onSnapshot(mailbox(email), { includeMetadataChanges: true }, (snapshot) => {
    if (snapshot.metadata.fromCache) return;
    onChange(snapshot.docs.map((item) => ({ id: item.id, role: item.data().role as ShareRole })));
  }, onError);
}

export function watchLibrary(id: string, onChange: (value: CloudLibrary) => void, onError: () => void) {
  return onSnapshot(libraryDoc(id), { includeMetadataChanges: true }, (snapshot) => {
    if (snapshot.metadata.fromCache || snapshot.metadata.hasPendingWrites) return;
    if (!snapshot.exists() || snapshot.data().deleted) onError();
    else onChange({ ...snapshot.data(), id } as CloudLibrary);
  }, onError);
}

export async function getCloudLibrary(id: string) {
  const snapshot = await getDocFromServer(libraryDoc(id));
  if (!snapshot.exists()) throw new Error('Missing cloud library');
  return { ...snapshot.data(), id } as CloudLibrary;
}

async function readArchiveRevision(libraryId: string, revisionId: string) {
  const revision = doc(revisions(libraryId), revisionId);
  const [metadata, snapshot] = await Promise.all([getDocFromServer(revision), getDocsFromServer(chunks(revision))]);
  const count: unknown = metadata.data()?.count;
  if (metadata.data()?.sealed !== true || !Number.isSafeInteger(count) || count !== snapshot.size) {
    throw new Error('Incomplete cloud revision');
  }
  const ordered = snapshot.docs.sort((a, b) => Number(a.id) - Number(b.id));
  if (ordered.some((item, index) => item.id !== String(index) || typeof item.data().text !== 'string')) {
    throw new Error('Invalid cloud revision');
  }
  return decodeArchive(ordered.map((item) => item.data().text).join(''));
}

export async function loadArchiveVersion(library: CloudLibrary) {
  if (!library.revision || library.deleted) throw new Error('Missing cloud revision');
  try {
    return { archive: await readArchiveRevision(library.id, library.revision), recovered: false };
  } catch (error) {
    if (!library.previousRevision) throw error;
    return { archive: await readArchiveRevision(library.id, library.previousRevision), recovered: true };
  }
}

export async function loadArchive(library: CloudLibrary) {
  return (await loadArchiveVersion(library)).archive;
}

async function deleteDocuments(refs: DocumentReference[]) {
  for (let start = 0; start < refs.length; start += groupSize) {
    const batch = writeBatch(firestore);
    refs.slice(start, start + groupSize).forEach((ref) => batch.delete(ref));
    await batch.commit();
  }
}

async function removeRevision(revision: DocumentReference, deletingLibrary = false) {
  if (!deletingLibrary) {
    const metadata = await getDocFromServer(revision);
    if (!metadata.exists()) return;
    if (!metadata.data().sealed && !metadata.data().discarded) {
      await updateDoc(revision, { discarded: true });
    }
  }
  const snapshot = await getDocsFromServer(chunks(revision));
  await deleteDocuments([...snapshot.docs.map((item) => item.ref), revision]);
}

interface ArchiveWrite {
  id: string;
  previous: string | null;
  archive: LibraryArchive;
}

export async function saveArchives(uid: string, writes: ArchiveWrite[]) {
  const pending = writes.map(({ id, previous, archive }) => {
    const serialized = JSON.stringify(archive);
    decodeArchive(serialized);
    const parent = libraryDoc(id);
    return { parent, revision: doc(revisions(id)), previous, archive, parts: splitArchive(serialized) };
  });

  let obsolete: (string | null)[];
  try {
    for (const { revision, parts } of pending) {
      const begin = writeBatch(firestore);
      begin.set(revision, { authorUid: uid, count: parts.length, sealed: false, received: 0, lastChunk: null, discarded: false });
      await begin.commit();
      for (const [index, text] of parts.entries()) {
        const batch = writeBatch(firestore);
        const chunk = String(index);
        batch.set(doc(chunks(revision), chunk), { text, index });
        batch.update(revision, { received: index + 1, lastChunk: chunk });
        await batch.commit();
      }
    }
    obsolete = await runTransaction(firestore, async (transaction) => {
      const current = await Promise.all(pending.map(({ parent }) => transaction.get(parent)));
      pending.forEach(({ parent, revision, previous, archive }, index) => {
        const data = current[index].data();
        if (!data || data.deleted || data.revision !== previous) throw new RevisionConflict();
        transaction.update(revision, { sealed: true });
        transaction.update(parent, { name: archive.library.name, revision: revision.id, previousRevision: previous });
      });
      return current.map((item) => (item.data()?.previousRevision as string | undefined) ?? null);
    });
  } catch (error) {
    const current = await Promise.allSettled(pending.map(({ parent }) => getDocFromServer(parent)));
    if (current.every((head, index) =>
      head.status === 'fulfilled' && head.value.data()?.revision === pending[index].revision.id)) {
      // The publication succeeded even though the client did not receive its acknowledgment.
      return pending.map(({ revision }) => revision.id);
    }
    // A revision that became active cannot be deleted, even if its acknowledgment was lost.
    for (const { revision } of pending) void removeRevision(revision).catch(() => undefined);
    if (current.some((head, index) => head.status === 'fulfilled' && head.value.exists()
      && head.value.data().revision !== pending[index].previous)) {
      throw new RevisionConflict();
    }
    throw error;
  }
  obsolete.forEach((id, index) => {
    if (id) void removeRevision(doc(revisions(pending[index].parent.id), id)).catch(() => undefined);
  });
  return pending.map(({ revision }) => revision.id);
}

export async function saveArchive(
  id: string, uid: string, previous: string | null, archive: LibraryArchive,
): Promise<string> {
  const [revision] = await saveArchives(uid, [{ id, previous, archive }]);
  return revision;
}

export async function importArchive(uid: string, deviceId: string, archive: LibraryArchive) {
  // The same browser and local library always map to the same import, including after a retry.
  const id = `${uid}_${deviceId}_${archive.library.id}`;
  const ref = libraryDoc(id);
  const ready = await runTransaction(firestore, async (transaction) => {
    const current = (await transaction.get(ref)).data();
    if (current) return Boolean(current.revision || current.deleted);
    transaction.set(ref, { ownerUid: uid, name: archive.library.name, revision: null, deleted: false });
    return false;
  });
  if (ready) return id;
  try {
    await saveArchive(id, uid, null, archive);
  } catch (error) {
    if (!(error instanceof RevisionConflict)) throw error;
    // Another tab may have completed this same import while its draft was being written.
    const current = await getCloudLibrary(id);
    if (current.ownerUid !== uid || (!current.revision && !current.deleted)) throw error;
  }
  return id;
}

export async function createCloudLibrary(uid: string, name: string, color?: string) {
  return importArchive(uid, crypto.randomUUID(), {
    library: { id: 1, name, color, createdAt: new Date() },
    rooms: [], shelves: [], books: [],
  });
}

export function watchMembers(id: string, onChange: (value: Membership[]) => void, onError: () => void) {
  return onSnapshot(members(id), { includeMetadataChanges: true }, (snapshot) => {
    if (snapshot.metadata.fromCache) return;
    onChange(snapshot.docs.map((item) => ({ email: item.id, role: item.data().role as ShareRole })));
  }, onError);
}

export async function changeMembership(id: string, email: string, role: ShareRole | null) {
  const batch = writeBatch(firestore);
  const member = doc(members(id), email);
  const invite = doc(mailbox(email), id);
  if (role) {
    batch.set(member, { role });
    batch.set(invite, { role });
  } else {
    batch.delete(member);
    batch.delete(invite);
  }
  await batch.commit();
}

export async function deleteCloudLibrary(library: CloudLibrary) {
  // Close access first. Retries skip this step once the library is marked.
  await runTransaction(firestore, async (transaction) => {
    const root = libraryDoc(library.id);
    const current = await transaction.get(root);
    if (!current.exists()) throw new Error('Missing cloud library');
    if (!current.data().deleted) {
      transaction.update(root, { deleted: true, revision: null, previousRevision: null, name: '' });
    }
  });
  try {
    await cleanDeletedLibrary(library.id);
  } catch (cause) {
    throw new LibraryCleanupPending('Library deletion started, but cleanup is still pending', { cause });
  }
}

function cleanDeletedLibrary(id: string) {
  const running = activeCleanups.get(id);
  if (running) return running;
  const cleanup = (async () => {
    const invitations = await getDocsFromServer(members(id));
    for (const invitation of invitations.docs) await changeMembership(id, invitation.id, null);
    const allRevisions = await getDocsFromServer(revisions(id));
    for (const revision of allRevisions.docs) await removeRevision(revision.ref, true);
  })().finally(() => activeCleanups.delete(id));
  activeCleanups.set(id, cleanup);
  return cleanup;
}

export async function deleteOwnedAndSharedLibraries(uid: string, email: string) {
  const owned = await getDocsFromServer(query(libraries, where('ownerUid', '==', uid)));
  for (const item of owned.docs) {
    await deleteCloudLibrary({ ...item.data(), id: item.id } as CloudLibrary);
  }
  const address = normalizeEmail(email);
  const shared = await getDocsFromServer(mailbox(address));
  for (const invite of shared.docs) await changeMembership(invite.id, address, null);
}
