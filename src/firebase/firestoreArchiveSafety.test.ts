/// <reference types="node" />
import 'fake-indexeddb/auto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  collection, connectFirestoreEmulator, deleteDoc, doc, getDocFromServer, getDocsFromServer,
  getFirestore, terminate, writeBatch,
} from 'firebase/firestore';
import { app } from './auth';
import {
  changeMembership, deleteCloudLibrary, getCloudLibrary, importArchive, LibraryCleanupPending, loadArchive, loadArchiveVersion,
  RevisionConflict, saveArchive, watchOwnedLibraries,
} from './cloudLibrary';
import { splitArchive, type LibraryArchive } from './libraryArchive';
import { createCloudWorkspace, type SyncStatus } from './cloudWorkspace';
import { appendDraftChunk, publishDraft, startDraft } from './firestoreTestSupport';
import { savePendingWorkspaceDraft, updateDraftActor } from './pendingWorkspaceDrafts';

vi.mock('./auth', async () => {
  const { initializeApp } = await import('firebase/app');
  return { app: initializeApp({ projectId: 'demo-iknihovna' }, 'archive-audit-owner') };
});

const host = process.env.FIRESTORE_EMULATOR_HOST;
const endpoint = host ? new URL('http://' + host) : null;
const ownerUid = 'archive-audit-owner';
const apps: FirebaseApp[] = [app];
const forbidden = { code: 'permission-denied' };
const createdAt = new Date('2025-01-01T00:00:00Z');

function connect(instance: FirebaseApp, uid: string) {
  if (!endpoint || !['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) || !endpoint.port) {
    throw new Error('These tests require a local Firestore emulator with an explicit port.');
  }

  const database = getFirestore(instance);
  connectFirestoreEmulator(database, endpoint.hostname, Number(endpoint.port), {
    mockUserToken: { sub: uid, email: uid + '@example.com', email_verified: true },
  });
  return database;
}

function archive(name: string, size = 1): LibraryArchive {
  return {
    library: { id: 1, name, createdAt },
    rooms: [{ id: 1, libraryId: 1, name: 'Čítárna', createdAt }],
    shelves: [{ id: 1, libraryId: 1, roomId: 1, name: 'Příběhy', createdAt }],
    books: Array.from({ length: size }, (_, index) => ({
      id: index + 1, libraryId: 1, roomId: 1, shelfId: 1, title: 'Kniha ' + index,
      author: 'Český autor', isbn: '', publishedYear: '2024', quantity: 2,
      notes: '📚 á '.repeat(9_000), scannedAt: createdAt,
    })),
  };
}

describe.runIf(Boolean(endpoint))('Archive safety in the local Firestore emulator', () => {
  beforeAll(() => { connect(app, ownerUid); });

  afterAll(async () => {
    await Promise.all(apps.map(async (instance) => {
      await terminate(getFirestore(instance));
      await deleteApp(instance);
    }));
  });

  it('round-trips a large archive across multiple upload batches', async () => {
    const large = archive('Velká knihovna', 43);
    const parts = splitArchive(JSON.stringify(large));
    expect(parts.length).toBeGreaterThan(10);
    expect(new TextEncoder().encode(JSON.stringify(large)).length).toBeGreaterThan(1_000_000);
    const id = await importArchive(ownerUid, crypto.randomUUID(), large);
    expect(await loadArchive(await getCloudLibrary(id))).toEqual(large);
  }, 60_000);

  it('reads the legacy archive format and retains it when first published under the new rules', async () => {
    const original = archive('Knihovna z předchozí verze');
    const id = 'legacy-' + crypto.randomUUID();
    const root = `${endpoint!.origin}/v1/projects/demo-iknihovna/databases/(default)/documents/cloudLibraries/${id}`;
    // Emulator-only fixture setup, representing documents already stored before the rules rollout.
    async function seed(path: string, fields: Record<string, object>) {
      const response = await fetch(root + path, {
        method: 'PATCH',
        headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields }),
      });
      expect(response.ok).toBe(true);
    }
    await seed('', {
      ownerUid: { stringValue: ownerUid }, name: { stringValue: original.library.name },
      revision: { stringValue: 'legacy' }, deleted: { booleanValue: false },
    });
    await seed('/revisions/legacy', {
      authorUid: { stringValue: ownerUid }, count: { integerValue: '1' }, sealed: { booleanValue: true },
    });
    await seed('/revisions/legacy/chunks/0', { text: { stringValue: JSON.stringify(original) } });
    expect(await loadArchive(await getCloudLibrary(id))).toEqual(original);
    await saveArchive(id, ownerUid, 'legacy', archive('Aktualizovaná knihovna'));
    expect((await getCloudLibrary(id)).previousRevision).toBe('legacy');
  }, 30_000);

  it('preserves the active archive after an upload fails partway through', async () => {
    const original = archive('Původní');
    const id = await importArchive(ownerUid, crypto.randomUUID(), original);
    const previous = (await getCloudLibrary(id)).revision;
    const database = getFirestore(app);
    const revisions = collection(database, 'cloudLibraries', id, 'revisions');
    const prototype = Object.getPrototypeOf(writeBatch(database)) as Pick<ReturnType<typeof writeBatch>, 'commit'>;
    const commit = prototype.commit;
    const interruption = new Error('Simulated interruption during the second chunk batch');
    const spy = vi.spyOn(prototype, 'commit')
      .mockImplementationOnce(commit)
      .mockImplementationOnce(commit)
      .mockRejectedValueOnce(interruption);
    try {
      await expect(saveArchive(id, ownerUid, previous, archive('Nedokončená', 43))).rejects.toBe(interruption);
    } finally {
      spy.mockRestore();
    }

    const active = await getCloudLibrary(id);
    expect(active.revision).toBe(previous);
    expect(await loadArchive(active)).toEqual(original);
    await vi.waitFor(async () => {
      expect((await getDocsFromServer(revisions)).docs.map((item) => item.id)).toEqual([previous]);
    }, { timeout: 12_000 });
  }, 60_000);

  it('publishes one concurrent save and rejects the stale contender without replacing the winner', async () => {
    const id = await importArchive(ownerUid, crypto.randomUUID(), archive('Společný základ'));
    const previous = (await getCloudLibrary(id)).revision;
    const candidates = [archive('První úprava'), archive('Druhá úprava')];
    const results = await Promise.allSettled(candidates.map((candidate) => saveArchive(id, ownerUid, previous, candidate)));
    const published = results.findIndex((result) => result.status === 'fulfilled');
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results[1 - published]).toMatchObject({ status: 'rejected', reason: expect.any(RevisionConflict) });
    expect(await loadArchive(await getCloudLibrary(id))).toEqual(candidates[published]);
  }, 30_000);

  it('keeps a conflicting local draft without replacing the server version', async () => {
    const original = archive('Společný základ');
    const id = await importArchive(ownerUid, crypto.randomUUID(), original);
    const base = await getCloudLibrary(id);
    const localTitle = 'Neuložená místní změna';
    const remoteTitle = 'Změna ze vzdáleného zařízení';
    await savePendingWorkspaceDraft(ownerUid, id, 'closed-conflicting-tab', base.revision, {
      ...original, books: [{ ...original.books[0], title: localTitle }],
    });
    await saveArchive(id, ownerUid, base.revision, {
      ...original, books: [{ ...original.books[0], title: remoteTitle }],
    });
    const status: SyncStatus[] = [];
    const reopened = createCloudWorkspace(ownerUid, (next) => status.push(next), () => {});
    try {
      reopened.setLibraries([{ library: await getCloudLibrary(id), role: 'owner' }]);
      await vi.waitFor(() => expect(status.at(-1)).toBe('conflict'), { timeout: 8_000 });
      expect((await reopened.db.books.toArray())[0].title).toBe(remoteTitle);
      expect((await reopened.readPendingDrafts()).find((draft) => draft.libraryId === id)?.archive.books[0].title)
        .toBe(localTitle);
      expect((await loadArchive(await getCloudLibrary(id))).books[0].title).toBe(remoteTitle);
    } finally {
      reopened.close();
    }
  }, 30_000);

  it('resumes an abandoned draft only when its base is still current', async () => {
    const id = await importArchive(ownerUid, crypto.randomUUID(), archive('Původní'));
    const head = await getCloudLibrary(id);
    await savePendingWorkspaceDraft(ownerUid, id, 'closed-tab', head.revision, archive('Obnovená'));
    const workspace = createCloudWorkspace(ownerUid, () => {}, () => {});
    try {
      workspace.setLibraries([{ library: head, role: 'owner' }]);
      await vi.waitFor(async () => {
        expect((await getCloudLibrary(id)).name).toBe('Obnovená');
        expect((await workspace.readPendingDrafts()).filter((draft) => draft.libraryId === id)).toHaveLength(0);
      }, { timeout: 8_000 });
      expect((await workspace.db.libraries.toArray())[0].name).toBe('Obnovená');
    } finally {
      workspace.close();
    }
  }, 30_000);

  it('never takes over or discards a draft leased by another active tab', async () => {
    const id = await importArchive(ownerUid, crypto.randomUUID(), archive('Uložená'));
    const head = await getCloudLibrary(id);
    const actorId = 'other-tab-' + crypto.randomUUID();
    await updateDraftActor(ownerUid, actorId);
    await savePendingWorkspaceDraft(ownerUid, id, actorId, head.revision, archive('Jiná karta'));
    const status: SyncStatus[] = [];
    const workspace = createCloudWorkspace(ownerUid, (value) => status.push(value), () => {});
    try {
      workspace.setLibraries([{ library: head, role: 'owner' }]);
      await vi.waitFor(() => expect(status.at(-1)).toBe('conflict'), { timeout: 8_000 });
      await workspace.reload();
      expect((await workspace.readPendingDrafts()).find((draft) => draft.libraryId === id)?.archive.library.name)
        .toBe('Jiná karta');
      expect((await getCloudLibrary(id)).revision).toBe(head.revision);
    } finally {
      workspace.close();
      await updateDraftActor(ownerUid, actorId, false);
    }
  }, 30_000);

  it('protects an active revision and an unfinished draft of another editor', async () => {
    const id = await importArchive(ownerUid, crypto.randomUUID(), archive('Základ'));
    const owner = getFirestore(app);
    const editorUid = 'archive-audit-editor';
    const editorApp = initializeApp({ projectId: 'demo-iknihovna' }, editorUid);
    apps.push(editorApp);
    const editor = connect(editorApp, editorUid);
    await changeMembership(id, editorUid + '@example.com', 'editor');
    const active = (await getCloudLibrary(id)).revision!;
    const draft = doc(editor, 'cloudLibraries', id, 'revisions', 'draft');
    const editorChunk = doc(draft, 'chunks', '0');
    await startDraft(draft, editorUid, 2);
    await appendDraftChunk(editor, draft, 0, 'První část rozpracované verze');
    const ownerDraft = doc(owner, draft.path);
    await expect(deleteDoc(ownerDraft)).rejects.toMatchObject(forbidden);
    await expect(deleteDoc(doc(owner, editorChunk.path))).rejects.toMatchObject(forbidden);
    await expect(deleteDoc(doc(editor, 'cloudLibraries', id, 'revisions', active, 'chunks', '0')))
      .rejects.toMatchObject(forbidden);
    expect((await getDocFromServer(editorChunk)).exists()).toBe(true);
    expect((await getCloudLibrary(id)).revision).toBe(active);
  }, 30_000);

  it('rejects incomplete publication and retains a readable fallback for invalid content', async () => {
    const original = archive('Poslední čitelná verze');
    const id = await importArchive(ownerUid, crypto.randomUUID(), original);
    const database = getFirestore(app);
    const root = doc(database, 'cloudLibraries', id);
    const previous = (await getCloudLibrary(id)).revision;
    const unfinished = doc(collection(root, 'revisions'));
    await startDraft(unfinished, ownerUid, 2);
    await appendDraftChunk(database, unfinished, 0, 'neplatný JSON');
    await expect(publishDraft(database, root, unfinished, previous)).rejects.toMatchObject(forbidden);
    await expect(deleteDoc(doc(unfinished, 'chunks', '0'))).rejects.toMatchObject(forbidden);
    expect((await getCloudLibrary(id)).revision).toBe(previous);

    await appendDraftChunk(database, unfinished, 1, ' pokračování');
    await publishDraft(database, root, unfinished, previous);
    const current = await getCloudLibrary(id);
    expect(current.previousRevision).toBe(previous);
    await expect(deleteDoc(doc(root, 'revisions', previous!, 'chunks', '0'))).rejects.toMatchObject(forbidden);
    expect(await loadArchiveVersion(current)).toEqual({ archive: original, recovered: true });
  }, 30_000);

  it('retains only a deletion marker after a completed cloud-library deletion', async () => {
    const id = await importArchive(ownerUid, crypto.randomUUID(), archive('K odstranění'));
    const readerUid = 'archive-delete-reader';
    const readerApp = initializeApp({ projectId: 'demo-iknihovna' }, readerUid);
    apps.push(readerApp);
    const reader = connect(readerApp, readerUid);
    await changeMembership(id, readerUid + '@example.com', 'reader');

    const root = doc(getFirestore(app), 'cloudLibraries', id);
    const library = await getCloudLibrary(id);
    const formerChunk = doc(root, 'revisions', library.revision!, 'chunks', '0');
    await deleteCloudLibrary(library);
    expect((await getDocFromServer(root)).data()).toEqual({
      ownerUid, name: '', revision: null, previousRevision: null, deleted: true,
    });
    for (const child of ['members', 'revisions']) {
      expect((await getDocsFromServer(collection(root, child))).size).toBe(0);
    }
    expect((await getDocFromServer(formerChunk)).exists()).toBe(false);
    expect((await getDocFromServer(doc(reader, 'libraryMailboxes', readerUid + '@example.com', 'memberships', id))).exists())
      .toBe(false);
    await expect(deleteDoc(root)).rejects.toMatchObject(forbidden);
  }, 30_000);

  it('blocks shared access immediately and resumes interrupted cleanup when the owner reconnects', async () => {
    const id = await importArchive(ownerUid, crypto.randomUUID(), archive('Přerušené mazání'));
    const readerUid = 'archive-interrupted-delete-reader';
    const readerApp = initializeApp({ projectId: 'demo-iknihovna' }, readerUid);
    apps.push(readerApp);
    const reader = connect(readerApp, readerUid);
    const email = readerUid + '@example.com';
    await changeMembership(id, email, 'reader');
    const library = await getCloudLibrary(id);
    const database = getFirestore(app);
    const prototype = Object.getPrototypeOf(writeBatch(database)) as Pick<ReturnType<typeof writeBatch>, 'commit'>;
    const interruption = new Error('Simulated interruption immediately after marking the library deleted');
    const spy = vi.spyOn(prototype, 'commit').mockRejectedValueOnce(interruption);
    try {
      await expect(deleteCloudLibrary(library)).rejects.toMatchObject({
        constructor: LibraryCleanupPending, cause: interruption,
      });
    } finally {
      spy.mockRestore();
    }

    const root = doc(database, 'cloudLibraries', id);
    expect((await getCloudLibrary(id)).deleted).toBe(true);
    await expect(getDocFromServer(doc(reader, root.path))).rejects.toMatchObject(forbidden);
    expect((await getDocFromServer(doc(root, 'members', email))).exists()).toBe(true);
    expect((await getDocFromServer(doc(root, 'revisions', library.revision!, 'chunks', '0'))).exists()).toBe(true);
    const failedResume = vi.spyOn(prototype, 'commit').mockRejectedValueOnce(interruption);
    const stop = watchOwnedLibraries(ownerUid, () => {}, () => {});
    try {
      await vi.waitFor(async () => {
        expect((await getDocsFromServer(collection(root, 'members'))).empty).toBe(true);
        expect((await getDocsFromServer(collection(root, 'revisions'))).empty).toBe(true);
        expect((await getDocFromServer(doc(reader, 'libraryMailboxes', email, 'memberships', id))).exists()).toBe(false);
      }, { timeout: 8000 });
      expect(failedResume).toHaveBeenCalled();
    } finally {
      stop();
      failedResume.mockRestore();
    }
  }, 30_000);
});
