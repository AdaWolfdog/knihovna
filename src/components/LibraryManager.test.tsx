// @vitest-environment jsdom
// @ts-nocheck
(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { LibraryManager } from './LibraryManager';
import { db, type Book, type Library, type Room, type Shelf } from '../db/db';

vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (querier: any) => querier(),
}));

vi.mock('./ScannerDialog', () => ({
  ScannerDialog: ({ title, children }) => <dialog open aria-label={title}>{children}</dialog>,
}));

describe('LibraryManager shelf books section', () => {
  let container: HTMLDivElement;
  let root: any;

  let librariesStore: Library[] = [];
  let roomsStore: Room[] = [];
  let shelvesStore: Shelf[] = [];
  let booksStore: Book[] = [];

  beforeEach(() => {
    librariesStore = [
      { id: 1, name: 'Hlavní knihovna', color: '#6366f1', createdAt: new Date() },
    ];
    roomsStore = [
      { id: 10, libraryId: 1, name: 'Obývák', createdAt: new Date() },
    ];
    shelvesStore = [
      { id: 100, libraryId: 1, roomId: 10, name: 'Police A1', createdAt: new Date() },
      { id: 101, libraryId: 1, roomId: 10, name: 'Police B2', createdAt: new Date() },
    ];
    booksStore = [
      {
        id: 1,
        libraryId: 1,
        roomId: 10,
        shelfId: 100,
        isbn: '9788025703670',
        title: 'Životy slavných',
        author: 'Jean de Nostredame',
        genre: 'Biografie',
        publishedYear: '2011',
        quantity: 2,
        scannedAt: new Date(),
      },
      {
        id: 2,
        libraryId: 1,
        roomId: 10,
        shelfId: 101,
        isbn: '9788000000002',
        title: 'Kniha na jiné polici',
        author: 'Jiný Autor',
        quantity: 1,
        scannedAt: new Date(),
      },
    ];

    vi.spyOn(db.libraries, 'toArray').mockImplementation(() => [...librariesStore] as any);
    vi.spyOn(db.rooms, 'toArray').mockImplementation(() => [...roomsStore] as any);
    vi.spyOn(db.shelves, 'toArray').mockImplementation(() => [...shelvesStore] as any);
    let pendingTransaction = Promise.resolve();
    vi.spyOn(db, 'transaction').mockImplementation((_mode, _tables, callback) => {
      const result = pendingTransaction.then(callback);
      pendingTransaction = result.then(() => undefined);
      return result;
    });

    vi.spyOn(db.books, 'get').mockImplementation(async (id) => booksStore.find((book) => book.id === id));
    vi.spyOn(db.books, 'each').mockImplementation((visit) => {
      booksStore.forEach(visit);
      return { then: (project) => project() } as any;
    });
    vi.spyOn(db.books, 'where').mockImplementation((index) => ({
      equals: (key) => ({ toArray: () => booksStore.filter((book) => book[index] === key) }),
    }) as any);

    vi.spyOn(db.books, 'update').mockImplementation(async (id: any, changes: any) => {
      const idx = booksStore.findIndex((b) => b.id === id);
      if (idx !== -1) {
        booksStore[idx] = { ...booksStore[idx], ...changes };
      }
      return 1;
    });

    vi.spyOn(db.books, 'delete').mockImplementation(async (id: any) => {
      const idx = booksStore.findIndex((b) => b.id === id);
      if (idx !== -1) {
        booksStore.splice(idx, 1);
      }
      return undefined;
    });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    vi.restoreAllMocks();
  });

  it('renders books from the active shelf in dedicated bottom section', async () => {
    await act(async () => {
      root.render(
        <LibraryManager
          activeShelfId={100}
          setActiveShelfId={vi.fn()}
          onSelectShelfForScanning={vi.fn()}
        />
      );
    });

    const shelfSection = container.querySelector('[data-testid="shelf-books-section"]');
    expect(shelfSection).not.toBeNull();
    expect(shelfSection?.textContent).toContain('Knihy v polici: Police A1');
    expect(shelfSection?.textContent).toContain('Životy slavných');
    expect(shelfSection?.textContent).toContain('Jean de Nostredame');
    expect(shelfSection?.textContent).toContain('2 ks');

    // Should NOT contain the book from shelf 101
    expect(shelfSection?.textContent).not.toContain('Kniha na jiné polici');
  });

  it('uses Czech plural forms for copy counts in all three location columns', async () => {
    const book = booksStore[0];
    const setActiveShelfId = vi.fn();
    const onSelectShelfForScanning = vi.fn();
    for (const [quantity, label] of [[0, '0 knih'], [1, '1 kniha'], [2, '2 knihy'], [3, '3 knihy'], [4, '4 knihy'], [5, '5 knih'], [21, '21 knih']]) {
      booksStore = quantity ? [{ ...book, quantity }] : [];
      await act(async () => {
        root.render(<LibraryManager activeShelfId={100} setActiveShelfId={setActiveShelfId} onSelectShelfForScanning={onSelectShelfForScanning} />);
      });
      const counts = [...container.querySelectorAll('h3')]
        .filter((heading) => /^(?:1\. Virtuální knihovny|2\. Místnosti|Police)$/.test(heading.textContent ?? ''))
        .map((heading) => heading.parentElement?.parentElement?.textContent);
      expect(counts).toHaveLength(3);
      for (const count of counts) expect(count).toContain(label);
    }
  });

  it('sorts the active shelf and keeps the same order and actions in its cover gallery', async () => {
    booksStore.push({ ...booksStore[0], id: 3, title: 'Abeceda', quantity: 5, coverUrl: 'https://covers.example/abeceda.jpg' });
    const renderShelf = async (activeShelfId: number) => {
      await act(async () => {
        root.render(<LibraryManager activeShelfId={activeShelfId} setActiveShelfId={vi.fn()} onSelectShelfForScanning={vi.fn()} />);
      });
    };

    await renderShelf(100);
    const section = container.querySelector('[data-testid="shelf-books-section"]')!;
    const firstRow = () => section.querySelector('tbody tr')?.textContent;
    expect(firstRow()).toContain('Abeceda');

    const sort = [...section.querySelectorAll('button')].find((button) => button.textContent === 'Řazení')!;
    await act(async () => sort.click());
    const choose = async (label: string) => {
      const option = [...section.querySelectorAll('fieldset label')].find((element) => element.textContent === label)!;
      await act(async () => option.querySelector('input')!.click());
    };
    await choose('Počet kusů');
    expect(firstRow()).toContain('Životy slavných');
    await choose('Sestupně');
    expect(firstRow()).toContain('Abeceda');

    const gallery = section.querySelector<HTMLButtonElement>('[aria-label="Dlaždice"]')!;
    await act(async () => gallery.click());
    expect(gallery.getAttribute('aria-pressed')).toBe('true');
    expect(section.querySelector('table')).toBeNull();
    expect([...section.querySelectorAll('li h3')].map((title) => title.textContent)).toEqual(['Abeceda', 'Životy slavných']);
    const firstTile = section.querySelector('li')!;
    expect(firstTile.querySelector('img')?.getAttribute('loading')).toBe('lazy');
    expect([...firstTile.querySelectorAll('button')].map((button) => button.title)).toEqual([
      'Upravit knihu', 'Odebrat 1 kus', 'Přidat 1 kus', 'Načíst údaje znovu podle ISBN', 'Přesunout knihu', 'Upravit knihu', 'Smazat knihu',
    ]);

    await renderShelf(101);
    expect([...section.querySelectorAll('li h3')].map((title) => title.textContent)).toEqual(['Kniha na jiné polici']);
  });

  it('applies each rapid click using the latest quantity', async () => {
    await act(async () => {
      root.render(
        <LibraryManager
          activeShelfId={100}
          setActiveShelfId={vi.fn()}
          onSelectShelfForScanning={vi.fn()}
        />
      );
    });

    const shelfSection = container.querySelector('[data-testid="shelf-books-section"]');
    const plusBtn = shelfSection?.querySelector('button[title="Přidat 1 kus"]') as HTMLButtonElement;
    expect(plusBtn).not.toBeNull();

    await act(async () => {
      plusBtn.click();
      plusBtn.click();
    });

    expect(db.books.update).toHaveBeenLastCalledWith(1, { quantity: 4 });
  });

  it('allows deleting a book from the shelf section with confirm', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);

    await act(async () => {
      root.render(
        <LibraryManager
          activeShelfId={100}
          setActiveShelfId={vi.fn()}
          onSelectShelfForScanning={vi.fn()}
        />
      );
    });

    const shelfSection = container.querySelector('[data-testid="shelf-books-section"]');
    const deleteBtn = shelfSection?.querySelector('button[title="Smazat knihu"]') as HTMLButtonElement;
    expect(deleteBtn).not.toBeNull();

    await act(async () => {
      deleteBtn.click();
    });

    expect(window.confirm).toHaveBeenCalled();
    expect(db.books.delete).toHaveBeenCalledWith(1);
    expect(container.querySelector('dialog[aria-label="Kniha byla smazána."] img')).not.toBeNull();
  });

  it('clicking another shelf or eye icon switches the active shelf', async () => {
    const setActiveShelfId = vi.fn();

    await act(async () => {
      root.render(
        <LibraryManager
          activeShelfId={100}
          setActiveShelfId={setActiveShelfId}
          onSelectShelfForScanning={vi.fn()}
        />
      );
    });

    const shelfB2Btn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Police B2')
    );
    expect(shelfB2Btn).toBeDefined();

    await act(async () => {
      shelfB2Btn?.click();
    });

    expect(setActiveShelfId).toHaveBeenCalledWith(101);
  });

  it('shows the first sorted shelf when switching libraries and rooms, and clears an empty room', async () => {
    const createdAt = new Date();
    librariesStore.push({ id: 2, name: 'Druhá knihovna', createdAt });
    roomsStore.push(
      { id: 21, libraryId: 2, name: 'A prázdná místnost', createdAt },
      { id: 22, libraryId: 2, name: 'B pracovna', createdAt },
      { id: 23, libraryId: 2, name: 'C dětský pokoj', createdAt },
    );
    shelvesStore.push(
      { id: 200, libraryId: 2, roomId: 22, name: 'Police Z', createdAt },
      { id: 201, libraryId: 2, roomId: 22, name: 'Police A', createdAt },
      { id: 210, libraryId: 2, roomId: 23, name: 'Police D', createdAt },
      { id: 211, libraryId: 2, roomId: 23, name: 'Police C', createdAt },
    );
    booksStore.push(
      { ...booksStore[0], id: 3, libraryId: 2, roomId: 22, shelfId: 201, title: 'Kniha z pracovny' },
      { ...booksStore[0], id: 4, libraryId: 2, roomId: 23, shelfId: 211, title: 'Kniha z dětského pokoje' },
    );
    await act(async () => root.render(<LibraryManager activeShelfId={100}
      setActiveShelfId={vi.fn()} onSelectShelfForScanning={vi.fn()} />));

    const preview = () => container.querySelector('[data-testid="shelf-books-section"]')?.textContent;
    const select = async (name: string) => {
      const label = [...container.querySelectorAll('span')].find((element) => element.textContent === name);
      expect(label).toBeDefined();
      await act(async () => label!.click());
    };
    await select('Druhá knihovna');
    expect(preview()).toContain('Police A');
    expect(preview()).toContain('Kniha z pracovny');
    await select('C dětský pokoj');
    expect(preview()).toContain('Police C');
    expect(preview()).toContain('Kniha z dětského pokoje');
    expect(preview()).not.toContain('Kniha z pracovny');
    await select('A prázdná místnost');
    expect(preview()).not.toContain('Kniha z dětského pokoje');
  });

  it('automatically selects the only shelf when switching to another library with 1 shelf', async () => {
    // Library 2 has 1 room (20) and 1 shelf (200)
    librariesStore.push({ id: 2, name: 'Druhá knihovna', color: '#10b981', createdAt: new Date() });
    roomsStore.push({ id: 20, libraryId: 2, name: 'Kabinet', createdAt: new Date() });
    shelvesStore.push({ id: 200, libraryId: 2, roomId: 20, name: 'Jediná police v kabinetu', createdAt: new Date() });

    const setActiveShelfId = vi.fn();

    await act(async () => {
      root.render(
        <LibraryManager
          activeShelfId={100}
          setActiveShelfId={setActiveShelfId}
          onSelectShelfForScanning={vi.fn()}
        />
      );
    });

    // Click on "Druhá knihovna"
    const lib2NameSpan = Array.from(container.querySelectorAll('span')).find((el) =>
      el.textContent === 'Druhá knihovna'
    );
    expect(lib2NameSpan).toBeDefined();
    const lib2Row = lib2NameSpan?.closest('div[class*="cursor-pointer"]');
    expect(lib2Row).not.toBeNull();

    await act(async () => {
      (lib2Row as HTMLElement)?.click();
    });

    // Should automatically set active shelf to 200
    expect(setActiveShelfId).toHaveBeenCalledWith(200);
  });

  it('automatically selects the only shelf when switching to another room with 1 shelf', async () => {
    // Add another room to library 1 with 1 shelf
    roomsStore.push({ id: 11, libraryId: 1, name: 'Ložnice', createdAt: new Date() });
    shelvesStore.push({ id: 102, libraryId: 1, roomId: 11, name: 'Police v ložnici', createdAt: new Date() });

    const setActiveShelfId = vi.fn();

    await act(async () => {
      root.render(
        <LibraryManager
          activeShelfId={100}
          setActiveShelfId={setActiveShelfId}
          onSelectShelfForScanning={vi.fn()}
        />
      );
    });

    // Click on "Ložnice" room
    const lozniceSpan = Array.from(container.querySelectorAll('span')).find((el) =>
      el.textContent === 'Ložnice'
    );
    expect(lozniceSpan).toBeDefined();
    const lozniceRow = lozniceSpan?.closest('div[class*="cursor-pointer"]');
    expect(lozniceRow).not.toBeNull();

    await act(async () => {
      (lozniceRow as HTMLElement)?.click();
    });

    expect(setActiveShelfId).toHaveBeenCalledWith(102);
  });
});
