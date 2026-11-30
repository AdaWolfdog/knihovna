import { deleteUser, EmailAuthProvider, getAuth, reauthenticateWithCredential } from 'firebase/auth';
import { doc, getDocFromServer, getFirestore, runTransaction } from 'firebase/firestore';
import { app } from './auth';
import { acceptWelcome, clearAccountSession, showWelcomeAfterAccountDeletion } from './accountSession';
import { deleteOwnedAndSharedLibraries } from './cloudLibrary';
import { clearAccountPendingDrafts } from './cloudWorkspace';

const firestore = getFirestore(app);

export async function isAccountClosing(uid: string) {
  return (await getDocFromServer(doc(firestore, 'accountClosures', uid))).exists();
}

async function initializeAccountClosure(uid: string, email: string) {
  const accountLock = doc(firestore, 'accountClosures', uid);
  const normalizedEmail = email.trim().toLowerCase();
  const mailboxLock = doc(firestore, 'mailboxClosures', normalizedEmail);

  await runTransaction(firestore, async (transaction) => {
    const [accountSnapshot, mailboxSnapshot] = await Promise.all([
      transaction.get(accountLock),
      transaction.get(mailboxLock),
    ]);
    const accountData = accountSnapshot.data();
    const mailboxData = mailboxSnapshot.data();

    if (accountSnapshot.exists() && accountData?.closed !== true) {
      throw new Error('Account closure marker is invalid.');
    }
    if (mailboxSnapshot.exists() && mailboxData?.uid !== uid) {
      throw new Error('The mailbox is already being closed for a different account.');
    }

    // The UID lock remains as the permanent tombstone. Recreate a missing mailbox lock on retry.
    if (!accountSnapshot.exists()) transaction.set(accountLock, { closed: true });
    if (!mailboxSnapshot.exists()) transaction.set(mailboxLock, { uid });
  });
}

async function removeMailboxClosure(uid: string, email: string) {
  const mailboxLock = doc(firestore, 'mailboxClosures', email);
  await runTransaction(firestore, async (transaction) => {
    const snapshot = await transaction.get(mailboxLock);
    if (!snapshot.exists()) return;
    if (snapshot.data().uid !== uid) throw new Error('The mailbox closure belongs to a different account.');
    transaction.delete(mailboxLock);
  });
}

/** Reauthenticate, lock the account, remove its cloud data, then delete the Firebase Auth user. */
export async function deleteAccountWithPassword(password: string) {
  const user = getAuth(app).currentUser;
  if (!user?.email) throw new Error('An email account is required to delete this account.');

  await reauthenticateWithCredential(user, EmailAuthProvider.credential(user.email, password));
  await user.getIdToken(true);
  const email = user.email.trim().toLowerCase();

  await initializeAccountClosure(user.uid, email);
  await deleteOwnedAndSharedLibraries(user.uid, email);
  await clearAccountPendingDrafts(user.uid);
  // Keep the UID tombstone, but remove the email lock before deleting the Auth user.
  await removeMailboxClosure(user.uid, email);

  // Auth state listeners may run as soon as deleteUser starts, so prepare the welcome state first.
  showWelcomeAfterAccountDeletion();
  try {
    await deleteUser(user);
    clearAccountSession(user.uid);
  } catch (error) {
    acceptWelcome();
    throw error;
  }
}
