import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { LibraryDatabase, moveBookToShelf, moveBooksToShelf, saveBookEdits, type Book } from './db';

const shelf = { libraryId: 1, roomId: 1, shelfId: 2 };
const book: Book = {
  id: 1, libraryId: 1, roomId: 1, shelfId: 1, title: 'Example book', author: 'Example author',
  isbn: '0140328726', publishedYear: '1988', quantity: 3, scannedAt: new Date(),
  notes: 'Source notes', publisher: 'Example publisher',
};
const matchingBook: Book = {
  ...book, ...shelf, id: 2, isbn: '9780140328721', quantity: 2, notes: 'Destination notes', publisher: undefined,
};
const editable = () => true;
let db: LibraryDatabase;

beforeEach(async () => {
  db = new LibraryDatabase('test-book-writes', { indexedDB: new IDBFactory(), IDBKeyRange });
  await db.libraries.add({ id: 1, name: 'Library', createdAt: book.scannedAt });
  await db.rooms.add({ id: 1, libraryId: 1, name: 'Room', createdAt: book.scannedAt });
  await db.shelves.bulkAdd([
    { id: 1, libraryId: 1, roomId: 1, name: 'First shelf', createdAt: book.scannedAt },
    { id: 2, libraryId: 1, roomId: 1, name: 'Second shelf', createdAt: book.scannedAt },
  ]);
  await db.books.bulkAdd([book, matchingBook]);
});

afterEach(async () => { await db.delete(); });

describe('editing a book', () => {
  it('keeps a newer quantity and catalog data when saving an edited title', async () => {
    await db.books.update(1, { quantity: 5, genre: 'Fiction' });
    expect(await saveBookEdits(book, { ...book, title: 'New title', genre: '' }, editable, db)).toBe('saved');
    expect(await db.books.get(1)).toMatchObject({ title: 'New title', quantity: 5, genre: 'Fiction' });
  });

  it('keeps newer values if both editors changed the same field', async () => {
    await db.books.update(1, { title: 'First change' });
    expect(await saveBookEdits(book, { ...book, title: 'Second change', quantity: 7 }, editable, db)).toBe('conflict');
    expect(await db.books.get(1)).toMatchObject({ title: 'First change', quantity: 3 });
  });

  it('checks current permissions after a book changes libraries', async () => {
    await db.books.update(1, { libraryId: 2 });
    expect(await saveBookEdits(book, { ...book, title: 'New title' }, (id) => id === 1, db)).toBe('unavailable');
    expect(await db.books.get(1)).toMatchObject({ title: book.title });
  });
});

describe('moving books', () => {
  it('recognizes equivalent ISBNs and merges a partial move after confirmation', async () => {
    await expect(moveBookToShelf(1, 1, shelf, 1, db)).rejects.toMatchObject({ metadataConflict: false });
    expect(await db.books.get(1)).toMatchObject({ quantity: 3 });
    await moveBookToShelf(1, 1, shelf, 1, db, 'merge');
    expect(await db.books.get(1)).toMatchObject({ quantity: 2, notes: 'Source notes' });
    expect(await db.books.get(2)).toMatchObject({
      quantity: 3, notes: 'Destination notes\n\nSource notes', publisher: 'Example publisher',
    });
    await moveBookToShelf(1, 1, shelf, 2, db, 'merge');
    expect(await db.books.get(1)).toBeUndefined();
    expect(await db.books.get(2)).toMatchObject({ quantity: 5, notes: 'Destination notes\n\nSource notes' });
  });

  it('keeps both records when populated details conflict and the user moves separately', async () => {
    await db.books.update(2, { publisher: 'Another publisher' });
    await expect(moveBookToShelf(1, 1, shelf, 3, db, 'merge')).rejects.toMatchObject({ metadataConflict: true });
    await moveBookToShelf(1, 1, shelf, 3, db, 'separate');
    expect(await db.books.where('shelfId').equals(2).toArray()).toMatchObject([
      { quantity: 3, publisher: 'Example publisher' },
      { quantity: 2, publisher: 'Another publisher' },
    ]);
  });

  it('rolls back a bulk move until the user confirms duplicates', async () => {
    const otherBook = { ...book, id: 3, isbn: '' };
    await db.books.add(otherBook);
    await expect(moveBooksToShelf([otherBook, book], shelf, editable, db)).rejects.toMatchObject({ metadataConflict: false });
    expect(await db.books.get(3)).toMatchObject({ shelfId: 1 });
    await moveBooksToShelf([otherBook, book], shelf, editable, db, 'merge');
    expect(await db.books.get(3)).toMatchObject({ shelfId: 2 });
    expect(await db.books.get(1)).toBeUndefined();
    expect(await db.books.get(2)).toMatchObject({ quantity: 5 });
  });
});
