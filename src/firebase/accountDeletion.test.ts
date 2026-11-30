/// <reference types="node" />
import { afterAll, expect, it, vi } from 'vitest';
import { deleteApp, initializeApp } from 'firebase/app';
import { applyActionCode, connectAuthEmulator, createUserWithEmailAndPassword, getAuth, sendEmailVerification } from 'firebase/auth';
import { connectFirestoreEmulator, doc, getDocFromServer, getFirestore, setDoc, terminate, writeBatch } from 'firebase/firestore';
import { app } from './auth';
import { changeMembership, createCloudLibrary } from './cloudLibrary';
import { deleteAccountWithPassword } from './deleteAccount';
import { appendDraftChunk, publishDraft, startDraft } from './firestoreTestSupport';

vi.mock('./auth', async () => {
  const { initializeApp } = await import('firebase/app');
  return { app: initializeApp({ projectId: 'demo-iknihovna', apiKey: 'demo-api-key' }, 'deletion-app') };
});

const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const extraApps: ReturnType<typeof initializeApp>[] = [];

function localEndpoint(host: string) {
  const endpoint = new URL(`http://${host}`);
  if (!['127.0.0.1', 'localhost', '[::1]'].includes(endpoint.hostname) || !endpoint.port) {
    throw new Error('Account deletion tests require loopback emulators with explicit ports.');
  }
  return endpoint;
}

afterAll(async () => {
  if (!firestoreHost || !authHost) return;
  for (const instance of [app, ...extraApps]) {
    await terminate(getFirestore(instance));
    await deleteApp(instance);
  }
});

it.runIf(Boolean(firestoreHost && authHost))('reauthenticates, blocks new writes, resumes cleanup, and deletes Auth last', async () => {
  const authEndpoint = localEndpoint(authHost!);
  const firestoreEndpoint = localEndpoint(firestoreHost!);
  const auth = getAuth(app);
  connectAuthEmulator(auth, authEndpoint.origin, { disableWarnings: true });
  const firestore = getFirestore(app);
  connectFirestoreEmulator(firestore, firestoreEndpoint.hostname, Number(firestoreEndpoint.port));
  const password = 'demo-local-testing';
  const email = `closing-${crypto.randomUUID()}@example.com`;
  const { user } = await createUserWithEmailAndPassword(auth, email, password);
  await sendEmailVerification(user);
  const response = await fetch(authEndpoint.origin + '/emulator/v1/projects/demo-iknihovna/oobCodes');
  expect(response.ok).toBe(true);
  const { oobCodes } = await response.json() as { oobCodes: { email: string; oobCode: string }[] };
  await applyActionCode(auth, oobCodes.find((code) => code.email === email)!.oobCode);
  await user.reload();
  await user.getIdToken(true);
  expect(user.emailVerified).toBe(true);

  const id = await createCloudLibrary(user.uid, 'Knihovna rušeného účtu');
  const outgoing = 'independent-reader@example.com';
  await changeMembership(id, outgoing, 'reader');
  const senderApp = initializeApp({ projectId: 'demo-iknihovna' }, 'deletion-audit-sender');
  extraApps.push(senderApp);
  const sender = getFirestore(senderApp);
  const senderUid = 'deletion-sender-fixture';
  connectFirestoreEmulator(sender, firestoreEndpoint.hostname, Number(firestoreEndpoint.port), {
    mockUserToken: { sub: senderUid, email: 'sender@example.com', email_verified: true },
  });
  const shared = doc(sender, 'cloudLibraries', 'shared-' + crypto.randomUUID());
  await setDoc(shared, { ownerUid: senderUid, name: 'Cizí knihovna', revision: null, deleted: false });
  const revision = doc(shared, 'revisions', 'first');
  await startDraft(revision, senderUid, 1);
  await appendDraftChunk(sender, revision, 0, '{}');
  await publishDraft(sender, shared, revision, null);
  async function invite() {
    const batch = writeBatch(sender);
    batch.set(doc(shared, 'members', email), { role: 'reader' });
    batch.set(doc(sender, 'libraryMailboxes', email, 'memberships', shared.id), { role: 'reader' });
    await batch.commit();
  }
  await invite();

  const closure = doc(firestore, 'accountClosures', user.uid);
  await expect(deleteAccountWithPassword('wrong-password')).rejects.toThrow();
  expect((await getDocFromServer(closure)).exists()).toBe(false);

  const prototype = Object.getPrototypeOf(writeBatch(firestore)) as Pick<ReturnType<typeof writeBatch>, 'commit'>;
  const interrupted = new Error('Simulated interruption during account cleanup');
  const spy = vi.spyOn(prototype, 'commit').mockRejectedValueOnce(interrupted);
  try {
    await expect(deleteAccountWithPassword(password)).rejects.toMatchObject({ cause: interrupted });
  } finally {
    spy.mockRestore();
  }
  expect(auth.currentUser?.uid).toBe(user.uid);
  expect((await getDocFromServer(closure)).data()).toEqual({ closed: true });
  await expect(createCloudLibrary(user.uid, 'Nemůže vzniknout')).rejects.toMatchObject({ code: 'permission-denied' });
  await expect(invite()).rejects.toMatchObject({ code: 'permission-denied' });

  await deleteAccountWithPassword(password);
  expect(auth.currentUser).toBeNull();
  expect((await getDocFromServer(doc(shared, 'members', email))).exists()).toBe(false);
  expect((await getDocFromServer(shared)).data()).toMatchObject({ deleted: false, revision: revision.id });

  const auditApp = initializeApp({ projectId: 'demo-iknihovna' }, 'deletion-audit-inspection');
  extraApps.push(auditApp);
  const audit = getFirestore(auditApp);
  connectFirestoreEmulator(audit, firestoreEndpoint.hostname, Number(firestoreEndpoint.port), {
    mockUserToken: { sub: user.uid, email, email_verified: true },
  });
  expect((await getDocFromServer(doc(audit, 'libraryMailboxes', email, 'memberships', shared.id))).exists()).toBe(false);
  expect((await getDocFromServer(doc(audit, 'mailboxClosures', email))).exists()).toBe(false);
  expect((await getDocFromServer(doc(audit, 'cloudLibraries', id))).data()).toMatchObject({
    name: '', revision: null, previousRevision: null, deleted: true,
  });
}, 30_000);
