import { useDatabase } from '../db/DatabaseContext';
import { BackToTop } from './BackToTop';
import { BookCoverImage } from './BookCoverImage';
import { attachStickyBookTable } from './stickyBookTable';
import { BookActions } from './BookActions';
import { MoveBookDialog } from './MoveBookDialog';
import { BookActionSuccess, type BookSuccessMessage } from './BookActionSuccess';
import { BookGallery } from './BookGallery';
import { BookViewToolbar } from './BookViewToolbar';
import { BookActionsHelpButton, SectionHelpButton } from './BookActionsHelp';
import { useBookView } from './useBookView';
import { useMobileLandscapeTable } from './useMobileLandscapeTable';
import { DEFAULT_LIBRARY_COLOR } from './libraryColors';
import { BookQuantityControl } from './BookQuantityControl';
import React, { useEffect, useState, useMemo } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { deleteBook, type Book } from '../db/db';
import { exportToXLSX, exportToCSV, prepareExportData } from '../services/exportService';
import { Search, BookOpen, FileSpreadsheet, FileText, Filter, Image as ImageIcon, Smartphone } from 'lucide-react';
import { ManualBookModal } from './ManualBookModal';
import { useLanguage } from '../i18n';

export const BookListTab: React.FC = () => {
  const { t, translateDynamic } = useLanguage();
  const { db, canEdit } = useDatabase();
  const isMobileLandscapeTable = useMobileLandscapeTable();
  const books = useLiveQuery(() => db.books.toArray(), []) || [];
  const libraries = useLiveQuery(() => db.libraries.toArray(), []) || [];
  const rooms = useLiveQuery(() => db.rooms.toArray(), []) || [];
  const shelves = useLiveQuery(() => db.shelves.toArray(), []) || [];

  const [searchQuery, setSearchQuery] = useState('');
  const [searchDraft, setSearchDraft] = useState('');
  const [selectedLibraryFilter, setSelectedLibraryFilter] = useState<number | 'all'>('all');
  const [selectedRoomFilter, setSelectedRoomFilter] = useState<number | 'all'>('all');
  const [selectedShelfFilter, setSelectedShelfFilter] = useState<number | 'all'>('all');

  // Edit modal state
  const [editingBook, setEditingBook] = useState<Book | null>(null);
  const [movingBook, setMovingBook] = useState<Book | null>(null);
  const [bookSuccess, setBookSuccess] = useState<BookSuccessMessage | null>(null);
  const showBookDeleted = () => setBookSuccess('bookDeleteSuccess');
  const [selectingBooks, setSelectingBooks] = useState(false);
  const [selectedBookIds, setSelectedBookIds] = useState<ReadonlySet<number>>(() => new Set());
  const [movingSelection, setMovingSelection] = useState<readonly Book[] | null>(null);
  const [deletingSelection, setDeletingSelection] = useState(false);
  const [bulkFailed, setBulkFailed] = useState(false);

  useEffect(() => {
    setSelectedBookIds(new Set());
    setBulkFailed(false);
  }, [searchQuery, selectedLibraryFilter, selectedRoomFilter, selectedShelfFilter]);

  // Maps for fast lookups
  const librariesMap = useMemo(() => new Map(libraries.map((l) => [l.id!, l])), [libraries]);
  const roomsMap = useMemo(() => new Map(rooms.map((r) => [r.id!, r])), [rooms]);
  const shelvesMap = useMemo(() => new Map(shelves.map((s) => [s.id!, s])), [shelves]);

  // Filter logic
  const filteredBooks = useMemo(() => {
    return books.filter((book) => {
      // Library filter
      if (selectedLibraryFilter !== 'all' && book.libraryId !== selectedLibraryFilter) return false;
      // Room filter
      if (selectedRoomFilter !== 'all' && book.roomId !== selectedRoomFilter) return false;
      // Shelf filter
      if (selectedShelfFilter !== 'all' && book.shelfId !== selectedShelfFilter) return false;

      // Text search query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchTitle = book.title?.toLowerCase().includes(q);
        const matchAuthor = book.author?.toLowerCase().includes(q);
        const matchIsbn = book.isbn?.toLowerCase().includes(q);
        const matchTranslator = book.translator?.toLowerCase().includes(q);
        const matchGenre = book.genre?.toLowerCase().includes(q);
        const matchKeywords = book.keywords?.toLowerCase().includes(q);
        return matchTitle || matchAuthor || matchIsbn || matchTranslator || matchGenre || matchKeywords;
      }

      return true;
    });
  }, [books, selectedLibraryFilter, selectedRoomFilter, selectedShelfFilter, searchQuery]);

  const bookView = useBookView(filteredBooks);
  const { view, sortedBooks } = bookView;
  const editableBooks = filteredBooks.filter((book) => book.id !== undefined && canEdit(book.libraryId));
  const selectedBooks = editableBooks.filter((book) => selectedBookIds.has(book.id!));
  const allSelected = editableBooks.length > 0 && selectedBooks.length === editableBooks.length;
  const bulkButtonClass = 'rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm font-medium hover:bg-indigo-50 focus-visible:ring-2 focus-visible:ring-indigo-500 disabled:opacity-50';

  const clearSelection = () => {
    setSelectedBookIds(new Set());
    setBulkFailed(false);
  };

  const deleteSelection = async () => {
    if (deletingSelection || !selectedBooks.length || !confirm(t('bulkDeleteConfirm', { count: selectedBooks.length }))) return;
    setDeletingSelection(true);
    setBulkFailed(false);
    try {
      const ids = selectedBooks.map((book) => book.id!);
      await db.transaction('rw', db.books, async () => {
        const current = await db.books.bulkGet(ids);
        if (current.some((book, index) => !book || !canEdit(book.libraryId)
          || book.libraryId !== selectedBooks[index].libraryId || book.shelfId !== selectedBooks[index].shelfId)) {
          throw new Error('A selected book changed location or is no longer editable');
        }
        await db.books.bulkDelete(ids);
      });
      clearSelection();
      setBookSuccess(ids.length === 1 ? 'bookDeleteSuccess' : 'booksDeleteSuccess');
    } catch (error) {
      console.error('Failed to delete the selected books:', error);
      setBulkFailed(true);
    } finally {
      setDeletingSelection(false);
    }
  };

  const renderSelection = (book: Book) => {
    const { id } = book;
    if (!selectingBooks || id === undefined || !canEdit(book.libraryId)) return null;
    return (
      <input
        type="checkbox"
        aria-label={t('bulkSelectBook', { title: book.title || t('unknownTitle') })}
        checked={selectedBookIds.has(id)}
        disabled={deletingSelection}
        className="mt-0.5 size-4 shrink-0 cursor-pointer accent-indigo-600"
        onChange={(event) => {
          const checked = event.target.checked;
          setSelectedBookIds((previous) => {
            const next = new Set(previous);
            if (checked) next.add(id);
            else next.delete(id);
            return next;
          });
        }}
      />
    );
  };

  // Export handlers
  const handleExportXLSX = () => {
    if (filteredBooks.length === 0) return alert(t('noBooksToExport'));
    const exportRows = prepareExportData(filteredBooks, librariesMap, roomsMap, shelvesMap);
    exportToXLSX(exportRows, `export_knih_${new Date().toISOString().substring(0, 10)}.xlsx`);
  };

  const handleExportCSV = () => {
    if (filteredBooks.length === 0) return alert(t('noBooksToExport'));
    const exportRows = prepareExportData(filteredBooks, librariesMap, roomsMap, shelvesMap);
    exportToCSV(exportRows, `export_knih_${new Date().toISOString().substring(0, 10)}.csv`);
  };

  // Delete book
  const handleDeleteBook = async (id: number) => {
    if (!confirm(t('confirmDeleteBook'))) return;
    try {
      if (await deleteBook(id, canEdit, db)) showBookDeleted();
    } catch (error) {
      console.error('Failed to delete the book:', error);
      alert(t('dbSaveError'));
    }
  };

  // Update book
  const handleSaveEditedBook = async (updatedFields: {
    isbn: string;
    title: string;
    author: string;
    publishedYear: string;
    translator?: string;
    illustrator?: string;
    editionNumber?: string;
    quantity: number;
    notes?: string;
    genre?: string;
    keywords?: string;
    coverUrl?: string;
  }) => {
    if (editingBook && editingBook.id && canEdit(editingBook.libraryId)) {
      await db.books.update(editingBook.id, updatedFields);
      setEditingBook(null);
    }
  };

  const availableRooms = useMemo(() => {
    if (selectedLibraryFilter === 'all') return rooms;
    return rooms.filter((r) => r.libraryId === selectedLibraryFilter);
  }, [rooms, selectedLibraryFilter]);

  const availableShelves = useMemo(() => {
    if (selectedRoomFilter !== 'all') {
      return shelves.filter((s) => s.roomId === selectedRoomFilter);
    }
    if (selectedLibraryFilter !== 'all') {
      return shelves.filter((s) => s.libraryId === selectedLibraryFilter);
    }
    return shelves;
  }, [shelves, selectedLibraryFilter, selectedRoomFilter]);

  const renderBookActions = (book: Book) => !canEdit(book.libraryId) ? null : (
    <BookActions
      layout={isMobileLandscapeTable ? 'flow' : 'pairs'}
      book={book}
      onMove={book.id === undefined ? undefined : () => setMovingBook(book)}
      onEdit={() => setEditingBook(book)}
      onDelete={() => handleDeleteBook(book.id!)}
    />
  );

  const actionsHeader = <th key="actions" className="p-3 text-right">{t('thActions')}</th>;

  return (
    <div className="max-w-6xl mx-auto px-4 pt-4 pb-6 sm:px-6 sm:pt-6 space-y-6">
      {/* Top Header & Export Buttons */}
      <div className="relative bg-white rounded-2xl shadow-sm border border-slate-200 p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="min-w-0 pr-10 md:pr-0">
          <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <BookOpen className="w-5 h-5 text-indigo-600" />
            {t('bookListTitle')} ({filteredBooks.length} / {books.length})
          </h2>
          <p className="text-xs text-slate-500">
            {t('bookListSubtitle')}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 md:pr-12">
          <button
            onClick={handleExportXLSX}
            disabled={filteredBooks.length === 0}
            className="flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-700 text-on-accent font-medium text-xs rounded-xl transition shadow-sm disabled:opacity-50 cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4" />
            <span>{t('exportXlsxBtn')}</span>
          </button>

          <button
            onClick={handleExportCSV}
            disabled={filteredBooks.length === 0}
            className="flex items-center gap-2 px-4 py-2 bg-indigo-600 hover:bg-indigo-700 text-on-accent font-medium text-xs rounded-xl transition shadow-sm disabled:opacity-50 cursor-pointer"
          >
            <FileText className="w-4 h-4" />
            <span>{t('exportCsvBtn')}</span>
          </button>
        </div>
        <div className="absolute right-3 top-3">
          <SectionHelpButton titleKey="exportHelpTitle" helpKey="exportHelp" />
        </div>
      </div>

      {/* Prominently Highlighted Filters Bar */}
      <div className="bg-gradient-to-r from-indigo-50 via-white to-indigo-50/50 rounded-2xl shadow-md border-2 border-indigo-200 p-5 space-y-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-bold text-indigo-900">
            <div className="p-1.5 bg-indigo-600 text-on-accent rounded-lg">
              <Filter className="w-4 h-4" />
            </div>
            <span className="text-base">{t('filterSearchHeading')}</span>
          </div>

          {(selectedLibraryFilter !== 'all' ||
            selectedRoomFilter !== 'all' ||
            selectedShelfFilter !== 'all' ||
            searchQuery !== '' ||
            searchDraft !== '') && (
            <button
              onClick={() => {
                setSelectedLibraryFilter('all');
                setSelectedRoomFilter('all');
                setSelectedShelfFilter('all');
                setSearchQuery('');
                setSearchDraft('');
              }}
              className="text-xs bg-indigo-100 hover:bg-indigo-200 text-indigo-800 font-semibold px-3 py-1 rounded-lg transition cursor-pointer"
            >
              {t('resetFiltersBtn')}
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 items-end sm:grid-cols-2 md:grid-cols-4 gap-4">
          {/* Search Input */}
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setSearchQuery(searchDraft);
            }}
          >
            <label htmlFor="book-list-search" className="block text-xs font-bold text-slate-700 mb-1">
              {t('searchQueryLabel')}
            </label>
            <div className="flex gap-2">
              <div className="relative min-w-0 flex-1">
                <Search className="w-4 h-4 text-indigo-500 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="book-list-search"
                  type="text"
                  value={searchDraft}
                  onChange={(e) => setSearchDraft(e.target.value)}
                  placeholder={t('searchPlaceholder')}
                  className="h-10 w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none shadow-sm"
                />
              </div>
              <button type="submit" className="h-10 shrink-0 rounded-xl bg-indigo-600 px-3 text-sm font-semibold text-on-accent shadow-sm transition hover:bg-indigo-700 cursor-pointer">
                {t('searchBtn')}
              </button>
            </div>
          </form>

          {/* Library Filter */}
          <div>
            <label htmlFor="book-filter-libraries" className="block text-xs font-bold text-slate-700 mb-1">
              {t('bookFilterLibraries')}
            </label>
            <select
              id="book-filter-libraries"
              value={selectedLibraryFilter}
              onChange={(e) => {
                const val = e.target.value === 'all' ? 'all' : Number(e.target.value);
                setSelectedLibraryFilter(val);
                setSelectedRoomFilter('all');
                setSelectedShelfFilter('all');
              }}
              className="h-10 w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none bg-white font-medium shadow-sm"
            >
              <option value="all">{t('allLibraries')}</option>
              {libraries.map((lib) => (
                <option key={lib.id} value={lib.id}>
                  {lib.name}
                </option>
              ))}
            </select>
          </div>

          {/* Room Filter */}
          <div>
            <label htmlFor="book-filter-rooms" className="block text-xs font-bold text-slate-700 mb-1">
              {t('col2Title')}
            </label>
            <select
              id="book-filter-rooms"
              value={selectedRoomFilter}
              onChange={(e) => {
                const val = e.target.value === 'all' ? 'all' : Number(e.target.value);
                setSelectedRoomFilter(val);
                setSelectedShelfFilter('all');
              }}
              className="h-10 w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none bg-white font-medium shadow-sm"
            >
              <option value="all">{t('allRooms')}</option>
              {availableRooms.map((room) => (
                <option key={room.id} value={room.id}>
                  {room.name}
                </option>
              ))}
            </select>
          </div>

          {/* Shelf Filter */}
          <div>
            <label htmlFor="book-filter-shelves" className="block text-xs font-bold text-slate-700 mb-1">
              {t('bookFilterShelves')}
            </label>
            <select
              id="book-filter-shelves"
              value={selectedShelfFilter}
              onChange={(e) => {
                const val = e.target.value === 'all' ? 'all' : Number(e.target.value);
                setSelectedShelfFilter(val);
              }}
              className="h-10 w-full px-3 py-2 text-sm border border-slate-300 rounded-xl focus:ring-2 focus:ring-indigo-500 outline-none bg-white font-medium shadow-sm"
            >
              <option value="all">{t('allShelves')}</option>
              {availableShelves.map((shelf) => (
                <option key={shelf.id} value={shelf.id}>
                  {shelf.name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      <div className="mb-3!">
        <BookViewToolbar
          {...bookView}
          afterView={<BookActionsHelpButton />}
          beforeView={
            <button
              type="button"
              aria-pressed={selectingBooks}
              disabled={deletingSelection || (!selectingBooks && !editableBooks.length)}
              className={`${bulkButtonClass} aria-pressed:border-indigo-500 aria-pressed:bg-indigo-50`}
              onClick={() => {
                setSelectingBooks(!selectingBooks);
                clearSelection();
              }}
            >
              {t('bulkSelect')}
            </button>
          }
        />
        {selectingBooks && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              className={bulkButtonClass}
              disabled={!editableBooks.length || deletingSelection}
              onClick={() => {
                if (allSelected) clearSelection();
                else setSelectedBookIds(new Set(editableBooks.map((book) => book.id!)));
              }}
            >
              {t(allSelected ? 'bulkClearSelection' : 'bulkSelectAll')}
            </button>
            <span role="status" className="text-sm tabular-nums text-slate-700">
              {t('bulkSelectedCount', { count: selectedBooks.length })}
            </span>
            <button type="button" className={bulkButtonClass} disabled={!selectedBooks.length || deletingSelection}
              onClick={() => setMovingSelection(selectedBooks)}>
              {t('bulkMove')}
            </button>
            <button type="button" className={`${bulkButtonClass} text-red-700`} disabled={!selectedBooks.length || deletingSelection}
              onClick={() => void deleteSelection()}>
              {t('bulkDelete')}
            </button>
          </div>
        )}
        {bulkFailed && <p role="alert" className="mt-2 text-sm text-red-700">{t('bulkFailed')}</p>}
      </div>

      <div className={`${filteredBooks.length ? 'book-list-return-space' : ''} ${view === 'gallery' && filteredBooks.length > 0
        ? ''
        : 'book-table-return-space bg-white rounded-2xl shadow-sm border border-slate-200 overflow-clip'}`}>
        {filteredBooks.length > 0 && <BackToTop />}
        {filteredBooks.length === 0 ? (
          <div className="p-12 text-center text-slate-400 text-sm">
            {t('noBooksFound')}
          </div>
        ) : view === 'gallery' ? (
          <BookGallery
            sortedBooks={sortedBooks}
            isMobileLandscapeTable={isMobileLandscapeTable}
            getLibraryColor={(book) => librariesMap.get(book.libraryId)?.color}
            renderBookActions={renderBookActions}
            onBookTitleClick={setEditingBook}
            canEditBook={(book) => canEdit(book.libraryId)}
            onBookDeleted={showBookDeleted}
            renderSelection={renderSelection}
          />
        ) : (
          <div>
            {/* Decent mobile orientation banner */}
            <div className="mobile-portrait-info-banner hidden items-center gap-2 bg-slate-50 border-b border-slate-200 px-4 py-2 text-xs text-slate-600">
              <Smartphone className="w-4 h-4 text-indigo-500 rotate-90 shrink-0" />
              <span>{t('orientationHint')}</span>
            </div>

            <div className="book-table-sticky" aria-hidden="true" inert />
            <div className="relative overflow-x-auto">
              <table ref={attachStickyBookTable} className="w-full text-left text-xs text-slate-700">
                <thead className="relative z-10 bg-slate-50 text-slate-500 uppercase font-semibold shadow-[0_1px_0_var(--color-slate-200)]">
                  <tr>
                    <th className="p-3 w-14 text-center mobile-portrait-hidden">{t('thCover')}</th>
                    <th className="p-3">{t('thTitleAuthor')}</th>
                    <th className="p-3 mobile-portrait-hidden">
                      <span className="mobile-landscape-hidden">{t('thGenreKeywords')}</span>
                      <span className="hidden mobile-landscape-only">
                        {translateDynamic(t('formLabelGenre'))}<br />
                        {translateDynamic(t('formLabelKeywords'))}
                      </span>
                    </th>
                    {isMobileLandscapeTable && actionsHeader}
                    <th className="p-3 mobile-portrait-hidden mobile-landscape-hidden">{t('thIsbn')}</th>
                    <th className="p-3 mobile-portrait-hidden">
                      <span className="mobile-landscape-hidden">{t('thLocation')}</span>
                      <span className="hidden mobile-landscape-only">{t('thLocationLandscape')}</span>
                    </th>
                    <th className="p-3 text-center mobile-portrait-hidden mobile-landscape-hidden">{t('thQuantity')}</th>
                    <th className="p-3 mobile-portrait-hidden">
                      <span className="mobile-landscape-hidden">{t('thYearEdition')}</span>
                      <span className="hidden mobile-landscape-only">{t('thEditionIsbnLandscape')}</span>
                    </th>
                    {!isMobileLandscapeTable && actionsHeader}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {sortedBooks.map((book) => {
                    const lib = librariesMap.get(book.libraryId);
                    const room = roomsMap.get(book.roomId);
                    const shelf = shelvesMap.get(book.shelfId);
                    const libColor = lib?.color || DEFAULT_LIBRARY_COLOR;

                    const actionsCell = (
                      <td key="actions" className="p-3 text-right">
                        <div className="flex flex-col items-end gap-1.5">
                          <BookQuantityControl book={book} onBookDeleted={showBookDeleted} compact="portrait" />

                          {renderBookActions(book)}
                          <BookQuantityControl book={book} onBookDeleted={showBookDeleted} compact="landscape" />
                        </div>
                      </td>
                    );

                    return (
                      <tr key={book.id} className="hover:bg-slate-50/80 transition">
                        <td className="p-3 text-center mobile-portrait-hidden">
                          <BookCoverImage
                            src={book.coverUrl}
                            alt={book.title}
                            className="w-10 h-14 object-cover rounded-md border border-slate-200 shadow-xs mx-auto bg-slate-200"
                            fallback={
                              <div className="w-10 h-14 bg-slate-100 border border-slate-200 rounded-md flex items-center justify-center text-slate-400 mx-auto">
                                <ImageIcon className="w-5 h-5 stroke-1" />
                              </div>
                            }
                          />
                        </td>
                        <td className="p-3">
                          <div className="flex items-start gap-1.5 font-bold text-slate-900 text-sm">
                            {renderSelection(book)}
                            <BookOpen className="mt-0.5 size-4 shrink-0" style={{ color: libColor }} aria-hidden="true" />
                            <button type="button" onClick={() => setEditingBook(book)} title={t(canEdit(book.libraryId) ? 'editBookTooltip' : 'bookDetailTitle')}
                              className="text-left hover:underline focus-visible:underline cursor-pointer">{book.title || t('unknownTitle')}</button>
                          </div>
                          <div className="text-slate-500">{book.author || t('unknownAuthor')}</div>
                          {book.translator && (
                            <div className="text-[11px] text-slate-400 mobile-landscape-hidden">
                              {t('translationPrefix')}
                              {book.illustrator && (
                                <div>{t('illustrationPrefix')} {book.illustrator}</div>
                              )}{' '}{book.translator}
                            </div>
                          )}
                        </td>
                        <td className="p-3 max-w-[180px] mobile-portrait-hidden">
                          {book.genre ? (
                            <span className="inline-block bg-indigo-50 text-indigo-700 font-semibold px-2 py-0.5 rounded text-[11px] mb-1">
                              {book.genre}
                            </span>
                          ) : (
                            <span className="text-slate-400 italic block mb-1">{t('noGenre')}</span>
                          )}
                          {book.keywords && (
                            <div className="text-[11px] text-slate-500 truncate" title={book.keywords}>
                              {book.keywords}
                            </div>
                          )}
                        </td>
                        {isMobileLandscapeTable && actionsCell}
                        <td className="p-3 font-mono text-slate-600 mobile-portrait-hidden mobile-landscape-hidden">
                          {book.isbn || <span className="text-slate-400 italic">{t('noIsbnText')}</span>}
                        </td>
                        <td className="p-3 mobile-portrait-hidden">
                          <div className="flex items-center gap-1.5 mobile-landscape-location">
                            <span className="contents mobile-landscape-location-line">
                              <span
                                className="w-2.5 h-2.5 rounded-full shrink-0 inline-block"
                                style={{ backgroundColor: libColor }}
                              />
                              <span className="font-medium text-slate-800">{lib?.name || '?'}</span>
                            </span>
                            <span className="contents mobile-landscape-location-line">
                              <span><span className="mobile-landscape-hidden">&rarr; </span>{room?.name || '?'} &rarr;</span>
                              <span className="font-semibold text-indigo-600">{shelf?.name || '?'}</span>
                            </span>
                          </div>
                        </td>
                        <td className="p-3 text-center mobile-portrait-hidden mobile-landscape-hidden">
                          <BookQuantityControl book={book} onBookDeleted={showBookDeleted} />
                        </td>
                        <td className="p-3 mobile-portrait-hidden">
                          <div>{book.publishedYear || '-'}</div>
                          {book.editionNumber && (
                            <div className="text-[10px] text-slate-400">{book.editionNumber}</div>
                          )}
                          <div className="hidden mobile-landscape-only font-mono text-slate-600">
                            {book.isbn || <span className="text-slate-400 italic">{t('noIsbnText')}</span>}
                          </div>
                        </td>
                        {!isMobileLandscapeTable && actionsCell}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>

      {movingBook && (
        <MoveBookDialog
          book={movingBook}
          libraries={libraries}
          rooms={rooms}
          shelves={shelves}
          onMoved={() => setBookSuccess('bookMoveSuccess')}
          onClose={() => setMovingBook(null)}
        />
      )}
      {movingSelection && (
        <MoveBookDialog
          selection={movingSelection}
          libraries={libraries}
          rooms={rooms}
          shelves={shelves}
          onMoved={() => {
            clearSelection();
            setBookSuccess(movingSelection.length === 1 ? 'bookMoveSuccess' : 'booksMoveSuccess');
          }}
          onClose={() => setMovingSelection(null)}
        />
      )}

      {bookSuccess && <BookActionSuccess message={bookSuccess} onClose={() => setBookSuccess(null)} />}

      {/* EDIT BOOK MODAL */}
      {editingBook && (
        <ManualBookModal
          initialData={editingBook}
          readOnly={!canEdit(editingBook.libraryId)}
          shelfName={shelvesMap.get(editingBook.shelfId)?.name || ''}
          onSave={handleSaveEditedBook}
          onClose={() => setEditingBook(null)}
        />
      )}
    </div>
  );
};
