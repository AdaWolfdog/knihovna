import Dexie, { type DexieOptions, type Table } from 'dexie';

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
) {
  const { libraryId, roomId, shelfId } = destination;
  await database.transaction('rw', [database.libraries, database.rooms, database.shelves, database.books], async () => {
    const book = await database.books.get(bookId);
    if (!book || book.shelfId !== sourceShelfId || shelfId === sourceShelfId) {
      throw new Error('The book location changed');
    }
    await validateBookDestination(destination, database);

    const availableCopies = book.quantity || 1;
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > availableCopies) {
      throw new Error('The selected number of copies is not available');
    }

    if (quantity === availableCopies) {
      await database.books.update(bookId, { libraryId, roomId, shelfId });
    } else {
      await database.books.update(bookId, { quantity: availableCopies - quantity });
      await database.books.add({ ...book, id: undefined, libraryId, roomId, shelfId, quantity });
    }
  });
}

export async function moveBooksToShelf(
  selection: readonly Book[],
  destination: BookLocation,
  canEdit: (libraryId: number) => boolean,
  database = db,
) {
  await database.transaction('rw', [database.libraries, database.rooms, database.shelves, database.books], async () => {
    if (!canEdit(destination.libraryId)) throw new Error('The destination is no longer editable');
    await validateBookDestination(destination, database);
    for (const source of selection) {
      const book = source.id === undefined ? undefined : await database.books.get(source.id);
      if (!book || book.libraryId !== source.libraryId || book.shelfId !== source.shelfId || !canEdit(book.libraryId)) {
        throw new Error('A selected book changed location or is no longer editable');
      }
      if (book.shelfId !== destination.shelfId) await database.books.update(book.id!, destination);
    }
  });
}
