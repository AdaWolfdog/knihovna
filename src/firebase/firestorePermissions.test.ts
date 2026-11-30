/// <reference types="node" />
import { afterEach, describe, expect, it } from 'vitest';
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app';
import { applyActionCode, connectAuthEmulator, createUserWithEmailAndPassword, deleteUser, getAuth, sendEmailVerification } from 'firebase/auth';
import {
  collection, connectFirestoreEmulator, doc, getDocFromServer, getDocsFromServer,
  getFirestore, query, setDoc, terminate, updateDoc, where, writeBatch, type Firestore,
} from 'firebase/firestore';

import { appendDraftChunk, publishDraft, startDraft } from './firestoreTestSupport';

const emulatorHost = process.env.FIRESTORE_EMULATOR_HOST;
const authEmulatorHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const projectId = 'demo-iknihovna';
const apps: FirebaseApp[] = [];

function localEndpoint(host: string | undefined) {
  const endpoint = new URL(`http://${host}`);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) || !endpoint.port) {
    throw new Error('These tests require a local emulator with an explicit port.');
  }
  return endpoint;
}

function createClient(uid: string, email?: string, emailVerified = false): Firestore {
  const endpoint = localEndpoint(emulatorHost);
  const app = initializeApp({ projectId }, `firestore-permissions-${uid}-${Math.random().toString(36).slice(2)}`);
  apps.push(app);
  const firestore = getFirestore(app);
  const token = email === undefined ? undefined : { sub: uid, email, email_verified: emailVerified };
  connectFirestoreEmulator(firestore, endpoint.hostname, Number(endpoint.port), token ? { mockUserToken: token } : undefined);
  return firestore;
}

async function createActiveLibrary(owner: Firestore, id: string, ownerUid = 'owner') {
  const root = doc(owner, 'cloudLibraries', id);
  const revisionId = 'owner-revision';
  const revision = doc(root, 'revisions', revisionId);
  await setDoc(root, { ownerUid, name: 'Rules test', revision: null, deleted: false });
  await startDraft(revision, ownerUid, 1);
  await appendDraftChunk(owner, revision, 0, '{"books":[]}');
  await publishDraft(owner, root, revision, null);
  return { root, revisionId };
}

async function share(owner: Firestore, libraryId: string, email: string, role: 'editor' | 'reader') {
  const batch = writeBatch(owner);
  batch.set(doc(owner, 'cloudLibraries', libraryId, 'members', email), { role });
  batch.set(doc(owner, 'libraryMailboxes', email, 'memberships', libraryId), { role });
  await batch.commit();
}

async function revoke(owner: Firestore, libraryId: string, email: string) {
  const batch = writeBatch(owner);
  batch.delete(doc(owner, 'cloudLibraries', libraryId, 'members', email));
  batch.delete(doc(owner, 'libraryMailboxes', email, 'memberships', libraryId));
  await batch.commit();
}

async function expectDenied(operation: Promise<unknown>) {
  await expect(operation).rejects.toMatchObject({ code: 'permission-denied' });
}

describe.runIf(Boolean(emulatorHost))('Firestore deployed-rule permissions (emulator)', () => {
  afterEach(async () => {
    await Promise.all(apps.splice(0).map(async (app) => {
      await terminate(getFirestore(app));
      await deleteApp(app);
    }));
  });

  it('denies public and unrelated users access to a private library and its revision', async () => {
    const owner = createClient('owner', 'owner@example.com', true);
    const anonymous = createClient('anonymous');
    const outsider = createClient('outsider', 'outside@example.com', true);
    const libraryId = `private-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const { root, revisionId } = await createActiveLibrary(owner, libraryId);

    await expectDenied(getDocFromServer(doc(anonymous, root.path)));
    await expectDenied(getDocFromServer(doc(outsider, root.path)));
    await expectDenied(updateDoc(doc(anonymous, root.path), { name: 'Unauthorized edit' }));
    await expectDenied(updateDoc(doc(outsider, root.path), { name: 'Unauthorized edit' }));
    await expectDenied(getDocsFromServer(query(collection(outsider, 'cloudLibraries'), where('ownerUid', '==', 'owner'))));
    await expectDenied(getDocFromServer(doc(outsider, 'cloudLibraries', libraryId, 'revisions', revisionId, 'chunks', '0')));
  });

  it('enforces verified email, reader/editor roles, owner-only sharing and deletion, and revocation', async () => {
    const owner = createClient('owner', 'owner@example.com', true);
    const reader = createClient('reader', 'READER@example.com', true);
    const unverifiedReader = createClient('unverified-reader', 'reader@example.com', false);
    const sameVerifiedEmail = createClient('different-uid', 'reader@example.com', true);
    const editor = createClient('editor', 'editor@example.com', true);
    const outsider = createClient('outsider', 'outside@example.com', true);
    const libraryId = `shared-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const { root, revisionId } = await createActiveLibrary(owner, libraryId);
    await share(owner, libraryId, 'reader@example.com', 'reader');
    await share(owner, libraryId, 'editor@example.com', 'editor');

    expect((await getDocFromServer(doc(reader, root.path))).exists()).toBe(true);
    expect((await getDocFromServer(doc(sameVerifiedEmail, root.path))).exists()).toBe(true);
    expect((await getDocFromServer(doc(reader, 'cloudLibraries', libraryId, 'revisions', revisionId, 'chunks', '0'))).exists()).toBe(true);
    expect((await getDocFromServer(doc(editor, root.path))).exists()).toBe(true);
    expect((await getDocFromServer(doc(owner, 'cloudLibraries', libraryId, 'members', 'reader@example.com'))).data()?.role).toBe('reader');
    await expectDenied(getDocFromServer(doc(unverifiedReader, root.path)));
    await expectDenied(getDocFromServer(doc(unverifiedReader, 'libraryMailboxes', 'reader@example.com', 'memberships', libraryId)));
    await expectDenied(getDocFromServer(doc(outsider, root.path)));

    await expectDenied(updateDoc(doc(reader, root.path), { name: 'Reader edit' }));
    await expectDenied(setDoc(doc(reader, root.path, 'revisions', 'reader-draft'), {
      authorUid: 'reader', count: 1, sealed: false,
    }));

    // An editor can publish a new revision, but cannot add members or delete the library.
    const editorRevisionId = 'editor-revision';
    const editorRevision = doc(editor, 'cloudLibraries', libraryId, 'revisions', editorRevisionId);
    await startDraft(editorRevision, 'editor', 1);
    await appendDraftChunk(editor, editorRevision, 0, '{"books":[]}');
    await publishDraft(editor, doc(editor, root.path), editorRevision, revisionId);

    const editorShare = writeBatch(editor);
    editorShare.set(doc(editor, 'cloudLibraries', libraryId, 'members', 'third@example.com'), { role: 'reader' });
    editorShare.set(doc(editor, 'libraryMailboxes', 'third@example.com', 'memberships', libraryId), { role: 'reader' });
    await expectDenied(editorShare.commit());
    await expectDenied(updateDoc(doc(editor, root.path), { deleted: true, revision: null }));

    // The owner can revoke paired records; the former member then loses access.
    await revoke(owner, libraryId, 'reader@example.com');
    await expectDenied(getDocFromServer(doc(reader, root.path)));
    expect((await getDocFromServer(doc(reader, 'libraryMailboxes', 'reader@example.com', 'memberships', libraryId))).exists()).toBe(false);
    await expectDenied(getDocFromServer(doc(reader, 'cloudLibraries', libraryId, 'revisions', editorRevisionId, 'chunks', '0')));

    // The owner retains the only permission to soft-delete the library.
    await updateDoc(root, { deleted: true, revision: null, previousRevision: null });
    expect((await getDocFromServer(root)).data()?.deleted).toBe(true);
  }, 20000);

  it('requires a verified email for the owner as well as the recipient', async () => {
    const verifiedOwner = createClient('owner', 'owner@example.com', true);
    const unverifiedOwner = createClient('owner', 'owner@example.com', false);
    const libraryId = `owner-unverified-${crypto.randomUUID()}`;
    const { root } = await createActiveLibrary(verifiedOwner, libraryId);
    await expectDenied(getDocFromServer(doc(unverifiedOwner, root.path)));
    await expectDenied(share(unverifiedOwner, libraryId, 'reader@example.com', 'reader'));
  }, 20000);

  it.runIf(Boolean(authEmulatorHost))('deleting an Auth account leaves Firestore libraries and shares', async () => {
    const firestoreAddress = localEndpoint(emulatorHost);
    const authAddress = localEndpoint(authEmulatorHost);
    const account = initializeApp({ projectId, apiKey: 'demo-api-key' }, 'account-deletion-audit');
    apps.push(account);
    const auth = getAuth(account);
    connectAuthEmulator(auth, authAddress.origin, { disableWarnings: true });
    const email = `owner-${crypto.randomUUID()}@example.com`;
    const { user } = await createUserWithEmailAndPassword(auth, email, 'local-test-password');
    await sendEmailVerification(user);
    const response = await fetch(authAddress.origin + '/emulator/v1/projects/demo-iknihovna/oobCodes');
    const { oobCodes } = await response.json() as { oobCodes: { email: string; oobCode: string }[] };
    await applyActionCode(auth, oobCodes.find((code) => code.email === email)!.oobCode);
    await user.reload();
    await user.getIdToken(true);
    const ownerUid = user.uid;
    const owner = getFirestore(account);
    connectFirestoreEmulator(owner, firestoreAddress.hostname, Number(firestoreAddress.port));
    const id = `account-deletion-${crypto.randomUUID()}`;
    const { root, revisionId } = await createActiveLibrary(owner, id, ownerUid);
    const reader = createClient('reader', 'reader@example.com', true);
    await share(owner, id, 'reader@example.com', 'reader');
    await deleteUser(user);
    expect(auth.currentUser).toBeNull();
    await expectDenied(getDocFromServer(root));

    const retained = await getDocFromServer(doc(reader, root.path));
    expect(retained.data()).toMatchObject({ ownerUid, deleted: false, revision: revisionId });
    expect((await getDocFromServer(doc(reader, root.path, 'revisions', revisionId, 'chunks', '0'))).exists()).toBe(true);
    expect((await getDocFromServer(doc(reader, 'libraryMailboxes', 'reader@example.com', 'memberships', id))).exists()).toBe(true);

    const { user: replacement } = await createUserWithEmailAndPassword(auth, email, 'local-test-password');
    expect(replacement.uid).not.toBe(ownerUid);
    await expectDenied(getDocFromServer(root));
  }, 30_000);
});
