/// <reference types="node" />
import { afterAll, describe, expect, it, vi } from 'vitest';
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  collection, connectFirestoreEmulator, doc, getDocFromServer, getDocsFromServer, getFirestore,
  setDoc, terminate, updateDoc, where, query, writeBatch,
} from 'firebase/firestore';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { LibraryDatabase, moveBookToShelf } from '../db/db';
import { app } from './auth';
import {
  changeMembership, deleteCloudLibrary, getCloudLibrary, importArchive, loadArchive, RevisionConflict, saveArchive, saveArchives,
} from './cloudLibrary';
import { createCloudWorkspace } from './cloudWorkspace';
import { decodeArchive, getImportDeviceId, readLibraryArchive, splitArchive, type LibraryArchive } from './libraryArchive';

vi.mock('./auth', async () => {
  const { initializeApp: init } = await import('firebase/app');
  return { app: init({ projectId: 'demo-iknihovna' }, 'rules-owner') };
});

const date = new Date('2025-03-23T12:00:00Z');
const source: LibraryArchive = {
  library: { id: 9, name: 'Čítárna', color: '#667799', createdAt: date },
  rooms: [{ id: 2, libraryId: 9, name: 'Obývák', createdAt: date }],
  shelves: [{ id: 3, libraryId: 9, roomId: 2, name: 'Příběhy', createdAt: date }],
  books: [{
    id: 4, libraryId: 9, roomId: 2, shelfId: 3, title: 'Příběh', isbn: '9788025703670',
    author: 'Český autor', publishedYear: '2024', quantity: 8, scannedAt: date,
    illustrator: 'A. Nová', notes: 'Poznámka', coverUrl: 'data:image/png;base64,' + 'A'.repeat(1_070_000),
  }],
};

describe('Library archive', () => {
  it('keeps a large cover, Czech names, dates, metadata and physical copy counts', () => {
    const serialized = JSON.stringify(source);
    const parts = splitArchive(serialized);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map((part) => new TextEncoder().encode(part).byteLength)
      .every((size) => size < 600_000)).toBe(true);
    expect(decodeArchive(parts.join(''))).toEqual(source);
    expect(splitArchive('a'.repeat(179_999) + '📚').map((part) => part.at(-1)))
      .toEqual(['a', '\udcda']);
  });

  it('keeps the original import identity after legacy storage is cleared', async () => {
    const database = new LibraryDatabase('import-device', { indexedDB: new IDBFactory(), IDBKeyRange });
    try {
      expect(await getImportDeviceId(database, 'legacy-device')).toBe('legacy-device');
      expect(await getImportDeviceId(database, null)).toBe('legacy-device');
      expect(await getImportDeviceId(database, 'another-device')).toBe('legacy-device');
    } finally {
      database.close();
    }
  });

  it('reads a single library atomically and leaves the original records intact', async () => {
    const local = new LibraryDatabase('local-test', { indexedDB: new IDBFactory(), IDBKeyRange });
    try {
      await local.libraries.bulkAdd([source.library, { id: 10, name: 'Other', createdAt: date }]);
      await local.rooms.bulkAdd(source.rooms);
      await local.shelves.bulkAdd(source.shelves);
      await local.books.bulkAdd(source.books);
      expect(await readLibraryArchive(local, 9)).toEqual(source);
      expect(await local.libraries.count()).toBe(2);
      expect(await local.books.get(4)).toEqual(source.books[0]);
    } finally {
      local.close();
    }
  });
});

const host = process.env.FIRESTORE_EMULATOR_HOST;
const clients: FirebaseApp[] = [app];
function client(uid: string, email: string, verified: boolean) {
  const clientApp = initializeApp({ projectId: 'demo-iknihovna' }, uid);
  clients.push(clientApp);
  const firestore = getFirestore(clientApp);
  const endpoint = new URL('http://' + host);
  connectFirestoreEmulator(firestore, endpoint.hostname, Number(endpoint.port), {
    mockUserToken: { sub: uid, email, email_verified: verified },
  });
  return firestore;
}

describe.runIf(Boolean(host))('Firestore rules and cloud migration', () => {
  afterAll(async () => {
    await Promise.all(clients.map(async (instance) => {
      await terminate(getFirestore(instance));
      await deleteApp(instance);
    }));
  });

  it('imports once, isolates accounts, enforces roles and preserves the latest revision', async () => {
    const endpoint = new URL('http://' + host);
    const owner = getFirestore(app);
    connectFirestoreEmulator(owner, endpoint.hostname, Number(endpoint.port), {
      mockUserToken: { sub: 'owner', email: 'owner@example.com', email_verified: true },
    });
    const [id, concurrentId] = await Promise.all([
      importArchive('owner', 'test-device', source),
      importArchive('owner', 'test-device', source),
    ]);
    expect(concurrentId).toBe(id);
    const first = await getCloudLibrary(id);
    expect(await importArchive('owner', 'test-device', source)).toBe(id);
    expect((await getCloudLibrary(id)).revision).toBe(first.revision);
    expect(await loadArchive(first)).toEqual(source);
    expect((await getDocsFromServer(query(collection(owner, 'cloudLibraries'), where('ownerUid', '==', 'owner')))).size).toBe(1);

    const editor = client('editor', 'EDITOR@example.com', true);
    const reader = client('reader', 'reader@example.com', true);
    const unverified = client('unverified', 'reader@example.com', false);
    const unrelated = client('other', 'other@example.com', true);
    const reference = (db: typeof owner) => doc(db, 'cloudLibraries', id);
    const original = (db: typeof owner) => doc(reference(db), 'revisions', first.revision!);
    const invite = (db: typeof owner, email: string) => doc(db, 'libraryMailboxes', email, 'memberships', id);
    const forbidden = { code: 'permission-denied' };
    await expect(getDocFromServer(reference(unrelated))).rejects.toMatchObject(forbidden);
    await changeMembership(id, 'editor@example.com', 'editor');
    await changeMembership(id, 'reader@example.com', 'reader');
    expect((await getDocFromServer(invite(reader, 'reader@example.com'))).data()?.role).toBe('reader');
    await expect(getDocFromServer(invite(editor, 'reader@example.com'))).rejects.toMatchObject(forbidden);
    await expect(getDocFromServer(invite(unverified, 'reader@example.com'))).rejects.toMatchObject(forbidden);
    await expect(getDocFromServer(reference(unverified))).rejects.toMatchObject(forbidden);
    expect((await getDocsFromServer(collection(original(reader), 'chunks'))).size).toBeGreaterThan(1);
    await expect(setDoc(doc(reference(reader), 'revisions', 'pretend'), {
      authorUid: 'reader', count: 1, sealed: false,
    })).rejects.toMatchObject(forbidden);
    await expect(updateDoc(reference(editor), { deleted: true, revision: null })).rejects.toMatchObject(forbidden);
    await expect(setDoc(doc(reference(editor), 'members', 'editor@example.com'), {
      role: 'reader',
    })).rejects.toMatchObject(forbidden);
    await expect(setDoc(invite(editor, 'other@example.com'), { role: 'reader' })).rejects.toMatchObject(forbidden);

    const draft = doc(reference(editor), 'revisions', 'editor-draft');
    await setDoc(draft, { authorUid: 'editor', count: 1, sealed: false });
    await setDoc(doc(draft, 'chunks', '0'), { text: JSON.stringify({ ...source, books: [] }) });
    await expect(getDocFromServer(doc(reference(reader), 'revisions', 'editor-draft', 'chunks', '0')))
      .rejects.toMatchObject(forbidden);
    await expect(updateDoc(reference(editor), { revision: 'editor-draft' })).rejects.toMatchObject(forbidden);

    const secondId = await importArchive('owner', 'second-device', {
      ...source, library: { ...source.library, name: 'Druhá čítárna' }, books: [],
    });
    const second = await getCloudLibrary(secondId);
    const workspace = createCloudWorkspace('owner', () => {}, () => {});
    try {
      workspace.setLibraries([{ library: first, role: 'owner' }, { library: second, role: 'reader' }]);
      await vi.waitFor(async () => expect(await workspace.db.libraries.count()).toBe(2), { timeout: 8000 });
      const [book] = await workspace.db.books.toArray();
      const shelves = await workspace.db.shelves.toArray();
      const target = shelves.find((shelf) => shelf.libraryId !== book.libraryId)!;
      expect(target.id).not.toBe(book.shelfId);
      const management = workspace.libraryManagement!;
      expect(management.owns(book.libraryId)).toBe(true);
      expect(management.owns(target.libraryId)).toBe(false);
      await expect(management.remove(target.libraryId)).rejects.toThrow('owner');
      await management.share(book.libraryId, ['bulk-one@example.com', 'BULK-TWO@example.com', 'bulk-one@example.com'], 'reader');
      const members = await getDocsFromServer(collection(reference(owner), 'members'));
      expect(members.docs.filter((member) => member.id.startsWith('bulk-'))).toHaveLength(2);
      await management.share(book.libraryId, ['bulk-one@example.com'], 'editor');
      expect((await getDocFromServer(doc(reference(owner), 'members', 'bulk-one@example.com'))).data()?.role).toBe('editor');
      await expect(workspace.db.shelves.update(target.id!, { name: 'Forbidden' })).rejects.toThrow('read-only');
      workspace.setLibraries([{ library: first, role: 'owner' }, { library: second, role: 'owner' }]);
      await moveBookToShelf(book.id!, book.shelfId, {
        libraryId: target.libraryId, roomId: target.roomId, shelfId: target.id!,
      }, 3, workspace.db);
      await vi.waitFor(async () => {
        expect((await getCloudLibrary(id)).revision).not.toBe(first.revision);
        expect((await getCloudLibrary(secondId)).revision).not.toBe(second.revision);
        expect(workspace.hasChanges()).toBe(false);
      }, { timeout: 8000 });
      expect((await loadArchive(await getCloudLibrary(id))).books[0].quantity).toBe(5);
      expect((await loadArchive(await getCloudLibrary(secondId))).books[0].quantity).toBe(3);
      expect((await loadArchive(await getCloudLibrary(secondId))).books[0].shelfId).toBe(source.shelves[0].id);

      workspace.setLibraries([{ library: first, role: 'owner' }]);
      await vi.waitFor(async () => expect(await workspace.db.libraries.count()).toBe(1));
      expect(await workspace.db.books.count()).toBe(1);
    } finally {
      workspace.close();
    }
    const currentSecond = await getCloudLibrary(secondId);
    await expect(saveArchives('owner', [
      { id: secondId, previous: currentSecond.revision, archive: source },
      { id, previous: first.revision, archive: source },
    ])).rejects.toThrow(RevisionConflict);
    expect((await getCloudLibrary(secondId)).revision).toBe(currentSecond.revision);
    await expect(saveArchive(id, 'owner', first.revision, source)).rejects.toThrow(RevisionConflict);
    const publish = writeBatch(editor);
    publish.update(draft, { sealed: true });
    publish.update(reference(editor), { revision: draft.id });
    await publish.commit();
    expect((await loadArchive(await getCloudLibrary(id))).books).toEqual([]);
    await changeMembership(id, 'editor@example.com', 'reader');
    await expect(setDoc(doc(reference(editor), 'revisions', 'new-draft'), {
      authorUid: 'editor', count: 1, sealed: false,
    })).rejects.toMatchObject(forbidden);
    await changeMembership(id, 'reader@example.com', null);
    await expect(getDocFromServer(reference(reader))).rejects.toMatchObject(forbidden);
    await deleteCloudLibrary(await getCloudLibrary(secondId));
    await deleteCloudLibrary(await getCloudLibrary(id));
    await expect(getDocFromServer(reference(editor))).rejects.toMatchObject(forbidden);
    expect((await getDocsFromServer(collection(reference(owner), 'revisions'))).size).toBe(0);
  }, 30000);
});
