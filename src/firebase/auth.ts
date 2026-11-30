import { beginAccountSession, monitorAccountSession, needsWelcome } from './accountSession';
import { initializeApp } from 'firebase/app';
import {
  beforeAuthStateChanged,
  createUserWithEmailAndPassword,
  getAuth,
  onAuthStateChanged,
  sendPasswordResetEmail,
  sendEmailVerification,
  signInWithEmailAndPassword,
  signOut,
  type User,
} from 'firebase/auth';

export const app = initializeApp({
  apiKey: 'AIzaSyAV8jyRFtVOZljRUpqRriOnDtf_3zOuAdo',
  authDomain: 'iknihovna.firebaseapp.com',
  projectId: 'iknihovna',
  storageBucket: 'iknihovna.firebasestorage.app',
  messagingSenderId: '647473917682',
  appId: '1:647473917682:web:a6c6e90c04b84b7fb56a6b',
});

const auth = getAuth(app);

export function watchAccount(onChange: (user: User | null, showWelcome: boolean) => void, canExpire: () => boolean) {
  let stopMonitoring: (() => void) | undefined;
  const unsubscribe = onAuthStateChanged(auth, (user) => {
    stopMonitoring?.();
    if (!user) {
      onChange(null, needsWelcome());
      return;
    }
    stopMonitoring = monitorAccountSession(user.uid, canExpire, () => signOut(auth), () => onChange(user, false));
  });
  return () => {
    unsubscribe();
    stopMonitoring?.();
  };
}

async function authenticate(remember: boolean, operation: () => Promise<unknown>) {
  const unsubscribe = beforeAuthStateChanged(auth, (user) => {
    if (user) beginAccountSession(user.uid, remember);
  });
  try {
    await operation();
  } finally {
    unsubscribe();
  }
}

export function registerAccount(email: string, password: string, remember: boolean) {
  return authenticate(remember, async () => {
    const credential = await createUserWithEmailAndPassword(auth, email.trim(), password);
    await sendEmailVerification(credential.user);
  });
}

export function logIn(email: string, password: string, remember: boolean) {
  return authenticate(remember, () => signInWithEmailAndPassword(auth, email.trim(), password));
}

export function logOut() {
  return signOut(auth);
}

export function resetPassword(email: string) {
  return sendPasswordResetEmail(auth, email.trim());
}

export function sendVerification(user: User) {
  return sendEmailVerification(user);
}

export async function refreshVerification(user: User) {
  await user.reload();
  await user.getIdToken(true);
  return user.emailVerified;
}
