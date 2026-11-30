import { doc, setDoc, writeBatch, type DocumentReference, type Firestore } from 'firebase/firestore';

export function startDraft(revision: DocumentReference, authorUid: string, count: number) {
  return setDoc(revision, { authorUid, count, sealed: false, received: 0, lastChunk: null, discarded: false });
}

export function appendDraftChunk(database: Firestore, revision: DocumentReference, index: number, text: string) {
  const batch = writeBatch(database);
  const chunk = String(index);
  batch.set(doc(revision, 'chunks', chunk), { text, index });
  batch.update(revision, { received: index + 1, lastChunk: chunk });
  return batch.commit();
}

export function publishDraft(database: Firestore, root: DocumentReference, revision: DocumentReference, previousRevision: string | null) {
  const batch = writeBatch(database);
  batch.update(revision, { sealed: true });
  batch.update(root, { revision: revision.id, previousRevision });
  return batch.commit();
}
