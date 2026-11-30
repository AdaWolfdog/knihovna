import { useDatabase } from '../db/DatabaseContext';
import { moveBookToShelf, moveBooksToShelf, type Book, type Library, type Room, type Shelf } from '../db/db';
import { useLanguage } from '../i18n';
import { MoveLocationDialog, type MoveDestinationLibrary } from './MoveLocationDialog';

type MoveBookDialogProps = {
  libraries: readonly Library[];
  rooms: readonly Room[];
  shelves: readonly Shelf[];
  onClose: () => void;
  onMoved: () => void;
} & ({ book: Book; selection?: never } | { book?: never; selection: readonly Book[] });

export function MoveBookDialog(props: MoveBookDialogProps) {
  const { book, selection, libraries, rooms, shelves, onClose } = props;
  const { language, t } = useLanguage();
  const { db, canEdit } = useDatabase();
  const collator = new Intl.Collator(language === 'emoji' ? 'cs' : language, { numeric: true });
  const byName = (left: { name: string }, right: { name: string }) => collator.compare(left.name, right.name);
  const firstSelectedShelf = selection?.[0]?.shelfId;
  const sourceShelf = book?.shelfId ?? (selection?.every((item) => item.shelfId === firstSelectedShelf) ? firstSelectedShelf : undefined);
  const shelvesByRoom = new Map<number, { id: number; libraryId: number; name: string }[]>();
  for (const { id, libraryId, roomId, name } of shelves) {
    if (id === undefined || id === sourceShelf) continue;
    const item = { id, libraryId, name };
    const options = shelvesByRoom.get(roomId);
    if (options) options.push(item);
    else shelvesByRoom.set(roomId, [item]);
  }

  const roomsByLibrary = new Map<number, MoveDestinationLibrary['rooms'][number][]>();
  for (const { id, libraryId, name } of rooms) {
    if (id === undefined) continue;
    const options = shelvesByRoom.get(id)?.filter((shelf) => shelf.libraryId === libraryId);
    if (!options?.length) continue;
    const item = { id, name, shelves: options.sort(byName) };
    const group = roomsByLibrary.get(libraryId);
    if (group) group.push(item);
    else roomsByLibrary.set(libraryId, [item]);
  }

  const destinations = libraries.flatMap(({ id, name }): MoveDestinationLibrary[] => {
    if (id === undefined || !canEdit(id)) return [];
    const options = roomsByLibrary.get(id);
    return options ? [{ id, name, rooms: options.sort(byName) }] : [];
  }).sort(byName);

  return (
    <MoveLocationDialog
      kind="book"
      title={selection ? t('bulkMove') : undefined}
      name={selection ? t('bulkSelectedCount', { count: selection.length }) : book.title || t('unknownTitle')}
      destinations={destinations}
      availableCopies={book?.quantity || 1}
      onMove={async (libraryId, roomId, shelfId, quantity, duplicateChoice) => {
        if (roomId === undefined || shelfId === undefined) {
          throw new Error('A destination shelf is required');
        }
        const destination = { libraryId, roomId, shelfId };
        if (selection) {
          await moveBooksToShelf(selection, destination, canEdit, db, duplicateChoice);
        } else {
          if (book.id === undefined) throw new Error('A book is required');
          await moveBookToShelf(book.id, book.shelfId, destination, quantity, db, duplicateChoice, canEdit);
        }
        props.onMoved();
      }}
      onClose={onClose}
    />
  );
}
