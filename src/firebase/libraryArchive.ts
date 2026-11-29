import type { Book, Library, LibraryDatabase, Room, Shelf } from '../db/db';

export interface LibraryArchive {
  library: Library;
  rooms: Room[];
  shelves: Shelf[];
  books: Book[];
}

export function getImportDeviceId(database: LibraryDatabase, legacy: string | null) {
  const key = 'knihovnik_cloud_import_device';
  return database.transaction('rw', database.settings, async () => {
    const stored = await database.settings.get(key);
    if (stored) return stored.value;
    const value = legacy || crypto.randomUUID();
    await database.settings.add({ key, value });
    return value;
  });
}

export function readLibraryArchive(database: LibraryDatabase, libraryId: number) {
  const { libraries, rooms, shelves, books } = database;
  return database.transaction('r', [libraries, rooms, shelves, books], async (): Promise<LibraryArchive> => {
    const library = await libraries.get(libraryId);
    if (!library) throw new Error('Missing library');
    return {
      library,
      rooms: await rooms.where('libraryId').equals(libraryId).toArray(),
      shelves: await shelves.where('libraryId').equals(libraryId).toArray(),
      books: await books.where('libraryId').equals(libraryId).toArray(),
    };
  });
}

export function decodeArchive(text: string): LibraryArchive {
  const archive: LibraryArchive = JSON.parse(text);
  const { library, rooms, shelves, books } = archive;
  const validId = (id: unknown): id is number => typeof id === "number" && Number.isSafeInteger(id) && id > 0;
  const timestamp = (value: Date) => {
    if (typeof value !== 'string') throw new Error('Invalid date');
    const restored = new Date(value);
    if (!Number.isFinite(restored.getTime())) throw new Error('Invalid date');
    return restored;
  };
  if (!validId(library.id) || typeof library.name !== 'string'
      || ![rooms, shelves, books].every(Array.isArray)) throw new Error('Invalid library');
  library.createdAt = timestamp(library.createdAt);
  const roomIds = new Set<number>();
  for (const room of rooms) {
    if (!validId(room.id) || roomIds.has(room.id) || room.libraryId !== library.id || typeof room.name !== 'string') {
      throw new Error('Invalid room');
    }
    room.createdAt = timestamp(room.createdAt);
    roomIds.add(room.id);
  }
  const shelfRooms = new Map<number, number>();
  for (const shelf of shelves) {
    if (!validId(shelf.id) || shelfRooms.has(shelf.id) || shelf.libraryId !== library.id
      || !roomIds.has(shelf.roomId) || typeof shelf.name !== 'string') throw new Error('Invalid shelf');
    shelf.createdAt = timestamp(shelf.createdAt);
    shelfRooms.set(shelf.id, shelf.roomId);
  }
  const bookIds = new Set<number>();
  for (const book of books) {
    if (!validId(book.id) || bookIds.has(book.id) || book.libraryId !== library.id
      || !shelfRooms.has(book.shelfId) || shelfRooms.get(book.shelfId) !== book.roomId
      || ![book.title, book.author, book.isbn, book.publishedYear].every((field) => typeof field === 'string')) {
      throw new Error('Invalid book');
    }
    book.scannedAt = timestamp(book.scannedAt);
    bookIds.add(book.id);
  }
  return archive;
}

// Leave room for UTF-8 expansion and Firestore document overhead. Never split a surrogate pair.
export function splitArchive(text: string) {
  const chunks: string[] = [];
  for (let start = 0; start < text.length;) {
    let end = Math.min(start + 180_000, text.length);
    const last = text.charCodeAt(end - 1);
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--;
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}
