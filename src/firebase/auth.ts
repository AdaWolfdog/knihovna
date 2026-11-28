import { initializeApp } from 'firebase/app';
import {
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

export function watchAccount(onChange: (user: User | null) => void) {
  return onAuthStateChanged(auth, onChange);
}

export async function registerAccount(email: string, password: string) {
  await createUserWithEmailAndPassword(auth, email.trim(), password);
}

export async function logIn(email: string, password: string) {
  await signInWithEmailAndPassword(auth, email.trim(), password);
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
