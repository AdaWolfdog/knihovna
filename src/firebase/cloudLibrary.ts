import {
  collection, doc, getDocFromServer, getDocsFromServer, getFirestore, onSnapshot,
  query, runTransaction, where, writeBatch, type DocumentReference,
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
  deleted: boolean;
}
export interface Membership { email: string; role: ShareRole }
export class RevisionConflict extends Error {}

const firestore = getFirestore(app);
const libraries = collection(firestore, 'cloudLibraries');
const libraryDoc = (id: string) => doc(libraries, id);
const mailbox = (email: string) => collection(firestore, 'libraryMailboxes', email, 'memberships');
const members = (id: string) => collection(libraryDoc(id), 'members');
const revisions = (id: string) => collection(libraryDoc(id), 'revisions');
const chunks = (revision: DocumentReference) => collection(revision, 'chunks');
const groupSize = 10;

export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export function watchOwnedLibraries(uid: string, onChange: (value: CloudLibrary[]) => void, onError: () => void) {
  return onSnapshot(query(libraries, where('ownerUid', '==', uid)), { includeMetadataChanges: true }, (snapshot) => {
    if (snapshot.metadata.fromCache) return;
    onChange(snapshot.docs.map((item) => ({ ...item.data(), id: item.id }) as CloudLibrary)
      .filter((item) => !item.deleted && item.revision !== null));
  }, onError);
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

export async function loadArchive(library: CloudLibrary) {
  if (!library.revision || library.deleted) throw new Error('Missing cloud revision');
  const revision = doc(revisions(library.id), library.revision);
  const [metadata, snapshot] = await Promise.all([getDocFromServer(revision), getDocsFromServer(chunks(revision))]);
  const count: unknown = metadata.data()?.count;
  if (!Number.isSafeInteger(count) || count !== snapshot.size) throw new Error('Incomplete cloud revision');
  const ordered = snapshot.docs.sort((a, b) => Number(a.id) - Number(b.id));
  if (ordered.some((item, index) => item.id !== String(index) || typeof item.data().text !== 'string')) {
    throw new Error('Invalid cloud revision');
  }
  return decodeArchive(ordered.map((item) => item.data().text).join(''));
}

async function deleteDocuments(refs: DocumentReference[]) {
  for (let start = 0; start < refs.length; start += groupSize) {
    const batch = writeBatch(firestore);
    refs.slice(start, start + groupSize).forEach((ref) => batch.delete(ref));
    await batch.commit();
  }
}

async function removeRevision(revision: DocumentReference) {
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

  try {
    for (const { revision, parts } of pending) {
      const begin = writeBatch(firestore);
      begin.set(revision, { authorUid: uid, count: parts.length, sealed: false });
      await begin.commit();
      for (let start = 0; start < parts.length; start += groupSize) {
        const batch = writeBatch(firestore);
        parts.slice(start, start + groupSize).forEach((text, offset) => {
          batch.set(doc(chunks(revision), String(start + offset)), { text });
        });
        await batch.commit();
      }
    }
    await runTransaction(firestore, async (transaction) => {
      const current = await Promise.all(pending.map(({ parent }) => transaction.get(parent)));
      pending.forEach(({ parent, revision, previous, archive }, index) => {
        const data = current[index].data();
        if (!data || data.deleted || data.revision !== previous) throw new RevisionConflict();
        transaction.update(revision, { sealed: true });
        transaction.update(parent, { name: archive.library.name, revision: revision.id });
      });
    });
  } catch (error) {
    // A revision that became active cannot be deleted, even if its acknowledgment was lost.
    for (const { revision } of pending) void removeRevision(revision).catch(() => undefined);
    throw error;
  }
  for (const { parent, previous } of pending) {
    if (previous) void removeRevision(doc(revisions(parent.id), previous)).catch(() => undefined);
  }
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
  // Close access before cleanup so a concurrent edit or a delayed invite cannot resurrect the library.
  const batch = writeBatch(firestore);
  batch.update(libraryDoc(library.id), { deleted: true, revision: null, name: "" });
  await batch.commit();
  const invitations = await getDocsFromServer(members(library.id));
  for (const invitation of invitations.docs) await changeMembership(library.id, invitation.id, null);
  const allRevisions = await getDocsFromServer(revisions(library.id));
  for (const revision of allRevisions.docs) await removeRevision(revision.ref);
}
