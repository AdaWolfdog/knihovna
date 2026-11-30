import Dexie, { type DexieOptions, type Table } from 'dexie';
import { canonicalBookIsbn } from '../services/bookIsbn';

export interface Library {
  id?: number;
  name: string;
  color?: string; // Hex or CSS color string (e.g., '#4f46e5')
  createdAt: Date;
}

export interface Room {
  id?: number;
  libraryId: number;
  name: string;
  createdAt: Date;
}

export interface Shelf {
  id?: number;
  roomId: number;
  libraryId: number;
  name: string;
  createdAt: Date;
}

export interface Book {
  id?: number;
  libraryId: number;
  roomId: number;
  shelfId: number;
  isbn: string;
  title: string;
  author: string;
  publishedYear: string;
  translator?: string;
  illustrator?: string;
  editionNumber?: string;
  copyNumber?: number; // Kept for backwards compatibility if needed
  quantity: number; // Number of physical copies on this shelf
  scannedAt: Date;
  notes?: string;
  genre?: string;
  keywords?: string;
  coverUrl?: string;
  // Background catalog metadata fields
  publisher?: string;
  placeOfPublication?: string;
  cnb?: string;
  physicalDescription?: string;
}

export class LibraryDatabase extends Dexie {
  libraries!: Table<Library>;
  rooms!: Table<Room>;
  shelves!: Table<Shelf>;
  books!: Table<Book>;
  settings!: Table<{ key: string; value: string }, string>;

  constructor(name = 'LibraryManagerDB', options?: DexieOptions) {
    super(name, options);
    this.version(1).stores({
      libraries: '++id, name, createdAt',
      rooms: '++id, libraryId, name',
      shelves: '++id, roomId, libraryId, name',
      books: '++id, libraryId, roomId, shelfId, isbn, title, author, scannedAt',
    });
    this.version(2).stores({ settings: 'key' });
  }
}

export const db = new LibraryDatabase();

const bookEditFields = [
  'isbn', 'title', 'author', 'publishedYear', 'translator', 'illustrator', 'editionNumber',
  'quantity', 'notes', 'genre', 'keywords', 'coverUrl',
] as const;

export type BookEditFields = Pick<Book, (typeof bookEditFields)[number]>;

export async function saveBookEdits(
  original: Book,
  draft: BookEditFields,
  canEdit: (libraryId: number) => boolean,
  database = db,
) {
  const id = original.id;
  if (id === undefined) return 'unavailable';

  return database.transaction('rw', database.books, async () => {
    const current = await database.books.get(id);
    if (!current || !canEdit(current.libraryId)) return 'unavailable';

    const changes: Partial<BookEditFields> = {};
    let changed = false;
    for (const field of bookEditFields) {
      const before = field === 'quantity' ? original.quantity || 1 : original[field]?.trim() ?? '';
      const after = field === 'quantity' ? draft.quantity : draft[field]?.trim() ?? '';
      if (before === after) continue;

      const latest = field === 'quantity' ? current.quantity || 1 : current[field]?.trim() ?? '';
      if (latest === after) continue;
      if (latest !== before) return 'conflict';

      Object.assign(changes, { [field]: after });
      changed = true;
    }
    if (changed) await database.books.update(id, changes);
    return 'saved';
  });
}

export async function deleteBook(id: number, canEdit: (libraryId: number) => boolean, database = db) {
  return database.transaction('rw', database.books, async () => {
    const book = await database.books.get(id);
    if (!book || !canEdit(book.libraryId)) return false;
    await database.books.delete(id);
    return true;
  });
}

export async function changeBookQuantity(
  id: number,
  delta: -1 | 1,
  confirmDeletion: () => boolean,
  database = db,
) {
  const changeQuantity = (allowDeletion: boolean) => database.transaction('rw', database.books, async () => {
    const book = await database.books.get(id);
    if (!book) return;

    const quantity = (book.quantity || 1) + delta;
    if (quantity > 0) {
      await database.books.update(id, { quantity });
    } else if (allowDeletion) {
      await database.books.delete(id);
      return 'deleted';
    } else {
      return 'confirmDeletion';
    }
  });

  if (await changeQuantity(false) === 'confirmDeletion' && confirmDeletion()) {
    // Re-read the book after the prompt in case another tab changed the quantity.
    return await changeQuantity(true) === 'deleted';
  }
  return false;
}

export async function moveRoomToLibrary(roomId: number, libraryId: number, database = db) {
  return database.transaction('rw', [database.libraries, database.rooms, database.shelves, database.books], async () => {
    const room = await database.rooms.get(roomId);
    if (!room || !await database.libraries.get(libraryId)) throw new Error('The room or target library no longer exists');
    if (room.libraryId === libraryId) return;

    await database.rooms.update(roomId, { libraryId });
    await database.shelves.where('roomId').equals(roomId).modify({ libraryId });
    await database.books.where('roomId').equals(roomId).modify({ libraryId });
  });
}

export async function moveShelfToRoom(shelfId: number, roomId: number, libraryId: number, database = db) {
  return database.transaction('rw', [database.libraries, database.rooms, database.shelves, database.books], async () => {
    const shelf = await database.shelves.get(shelfId);
    const room = await database.rooms.get(roomId);
    if (!shelf || room?.libraryId !== libraryId || !await database.libraries.get(libraryId)) {
      throw new Error('The shelf or target room no longer exists');
    }
    const location = { roomId, libraryId };
    if (shelf.roomId !== roomId || shelf.libraryId !== libraryId) {
      await database.shelves.update(shelfId, location);
      await database.books.where('shelfId').equals(shelfId).modify(location);
    }
  });
}

type BookLocation = Pick<Book, 'libraryId' | 'roomId' | 'shelfId'>;
export type DuplicateMoveChoice = 'ask' | 'merge' | 'separate';

export class DuplicateMoveError extends Error {
  constructor(metadataConflict: boolean) {
    super(metadataConflict ? 'The destination has conflicting book details' : 'The destination already contains this ISBN');
    this.metadataConflict = metadataConflict;
  }

  readonly metadataConflict: boolean;
}

const mergeFields = [
  'title', 'author', 'publishedYear', 'translator', 'illustrator', 'editionNumber', 'genre', 'keywords',
  'coverUrl', 'publisher', 'placeOfPublication', 'cnb', 'physicalDescription', 'copyNumber',
] as const;

async function moveBookCopies(
  book: Book,
  destination: BookLocation,
  quantity: number,
  choice: DuplicateMoveChoice,
  database: LibraryDatabase,
) {
  const id = book.id!;
  const availableCopies = book.quantity || 1;
  const isbn = canonicalBookIsbn(book.isbn);
  if (isbn && choice !== 'separate') {
    const matches = await database.books.where('shelfId').equals(destination.shelfId)
      .and((candidate) => canonicalBookIsbn(candidate.isbn) === isbn).toArray();
    const [match] = matches;
    if (match?.id !== undefined) {
      // Keep the original records when there is more than one candidate or a field would be lost.
      const changes: Partial<Book> = {};
      const conflicting = matches.length > 1 || mergeFields.some((field) => {
        const source = String(book[field] ?? '').trim();
        const target = String(match[field] ?? '').trim();
        if (source && target && source !== target) return true;
        if (source && !target) Object.assign(changes, { [field]: book[field] });
        return false;
      });
      if (conflicting || choice === 'ask') throw new DuplicateMoveError(conflicting);

      const targetNotes = match.notes?.trim() ?? '';
      const sourceNotes = book.notes?.trim() ?? '';
      const containsSource = `\n\n${targetNotes}\n\n`.includes(`\n\n${sourceNotes}\n\n`);
      const notes = sourceNotes && !containsSource ? [targetNotes, sourceNotes].filter(Boolean).join('\n\n') : targetNotes;
      await database.books.update(match.id, {
        ...changes,
        quantity: (match.quantity || 1) + quantity,
        scannedAt: match.scannedAt > book.scannedAt ? match.scannedAt : book.scannedAt,
        ...(notes ? { notes } : {}),
      });
      if (quantity === availableCopies) await database.books.delete(id);
      else await database.books.update(id, { quantity: availableCopies - quantity });
      return;
    }
  }

  if (quantity === availableCopies) {
    await database.books.update(id, destination);
  } else {
    await database.books.update(id, { quantity: availableCopies - quantity });
    await database.books.add({ ...book, ...destination, id: undefined, quantity });
  }
}

async function validateBookDestination({ libraryId, roomId, shelfId }: BookLocation, database: LibraryDatabase) {
  const shelf = await database.shelves.get(shelfId);
  const room = await database.rooms.get(roomId);
  if (shelf?.roomId !== roomId || shelf.libraryId !== libraryId
    || room?.libraryId !== libraryId || !await database.libraries.get(libraryId)) {
    throw new Error('The destination shelf changed');
  }
}

export async function moveBookToShelf(
  bookId: number,
  sourceShelfId: number,
  destination: BookLocation,
  quantity: number,
  database = db,
  choice: DuplicateMoveChoice = 'ask',
  canEdit: (libraryId: number) => boolean = () => true,
) {
  await database.transaction('rw', [database.libraries, database.rooms, database.shelves, database.books], async () => {
    const book = await database.books.get(bookId);
    if (!book || book.shelfId !== sourceShelfId || destination.shelfId === sourceShelfId
      || !canEdit(book.libraryId) || !canEdit(destination.libraryId)) {
      throw new Error('The book location changed');
    }
    await validateBookDestination(destination, database);

    const availableCopies = book.quantity || 1;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > availableCopies) {
      throw new Error('The selected number of copies is not available');
    }

    await moveBookCopies(book, destination, quantity, choice, database);
  });
}

export async function moveBooksToShelf(
  selection: readonly Book[],
  destination: BookLocation,
  canEdit: (libraryId: number) => boolean,
  database = db,
  choice: DuplicateMoveChoice = 'ask',
) {
  await database.transaction('rw', [database.libraries, database.rooms, database.shelves, database.books], async () => {
    if (!canEdit(destination.libraryId)) throw new Error('The destination is no longer editable');
    await validateBookDestination(destination, database);
    for (const source of selection) {
      const book = source.id === undefined ? undefined : await database.books.get(source.id);
      if (!book || book.libraryId !== source.libraryId || book.shelfId !== source.shelfId || !canEdit(book.libraryId)) {
        throw new Error('A selected book changed location or is no longer editable');
      }
      if (book.shelfId !== destination.shelfId) {
        await moveBookCopies(book, destination, book.quantity || 1, choice, database);
      }
    }
  });
}
