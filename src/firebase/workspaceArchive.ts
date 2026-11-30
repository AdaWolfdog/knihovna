import type { LibraryArchive } from './libraryArchive';

type Table = 'library' | 'rooms' | 'shelves' | 'books';
type Ids = Record<Table, Map<number, number>>;

const emptyIds = (): Ids => ({ library: new Map(), rooms: new Map(), shelves: new Map(), books: new Map() });

function remap(archive: LibraryArchive, id: (table: Table, key: number) => number): LibraryArchive {
  const libraryId = id('library', archive.library.id!);
  return {
    library: { ...archive.library, id: libraryId },
    rooms: archive.rooms.map((room) => ({ ...room, libraryId, id: id('rooms', room.id!) })),
    shelves: archive.shelves.map((shelf) => ({
      ...shelf, libraryId, id: id('shelves', shelf.id!), roomId: id('rooms', shelf.roomId),
    })),
    books: archive.books.map((book) => ({
      ...book, libraryId, id: id('books', book.id!), roomId: id('rooms', book.roomId),
      shelfId: id('shelves', book.shelfId),
    })),
  };
}

// Imported libraries can reuse the same numeric keys. Negative workspace keys also leave the
// positive auto-incrementing keys available for new rows until they are saved to their library.
export type CloudShelfReference = readonly [libraryId: string, shelfId: number];

export class WorkspaceKeys {
  private next = -1;
  private ids = new Map<string, Ids>();

  shelfReference(localId: number): CloudShelfReference | undefined {
    for (const [libraryId, tables] of this.ids) {
      for (const [shelfId, mappedId] of tables.shelves) {
        if (mappedId === localId) return [libraryId, shelfId];
      }
    }
  }

  shelfLocalId([libraryId, shelfId]: CloudShelfReference): number | undefined {
    return this.ids.get(libraryId)?.shelves.get(shelfId);
  }

  read(cloudId: string, archive: LibraryArchive) {
    const previous = this.ids.get(cloudId);
    const next = emptyIds();
    const local = remap(archive, (table, key) => {
      const stableLibraryKey = table === 'library' ? previous?.library.values().next().value : undefined;
      const localKey = next[table].get(key) ?? previous?.[table].get(key) ?? stableLibraryKey ?? this.next--;
      next[table].set(key, localKey);
      return localKey;
    });
    return { archive: local, commit: () => this.ids.set(cloudId, next) };
  }

  write(cloudId: string, archive: LibraryArchive) {
    const previous = this.ids.get(cloudId)!;
    const reverse = emptyIds();
    const next = emptyIds();
    const maximum = { library: 0, rooms: 0, shelves: 0, books: 0 };
    for (const table of Object.keys(previous) as Table[]) {
      for (const [remote, local] of previous[table]) {
        reverse[table].set(local, remote);
        maximum[table] = Math.max(maximum[table], remote);
      }
    }
    const remote = remap(archive, (table, local) => {
      let key = reverse[table].get(local);
      if (key === undefined) {
        key = ++maximum[table];
        reverse[table].set(local, key);
      }
      next[table].set(key, local);
      return key;
    });
    return { archive: remote, commit: () => this.ids.set(cloudId, next) };
  }
}
