import type { ReactNode } from 'react';
import { BookOpen, Image as ImageIcon, Smartphone } from 'lucide-react';
import type { Book } from '../db/db';
import { useLanguage } from '../i18n';
import { BookCoverImage } from './BookCoverImage';
import { BookQuantityControl } from './BookQuantityControl';
import { DEFAULT_LIBRARY_COLOR } from './libraryColors';
import { attachStickyBookTable } from './stickyBookTable';

interface BookTableProps {
  books: readonly Book[];
  isMobileLandscapeTable: boolean;
  roundBottom?: boolean;
  getLibraryColor: (book: Book) => string | undefined;
  getLocation?: (book: Book) => { library?: string; room?: string; shelf?: string };
  renderBookActions: (book: Book) => ReactNode;
  renderSelection?: (book: Book) => ReactNode;
  onBookTitleClick: (book: Book) => void;
  canEditBook: (book: Book) => boolean;
  onBookDeleted: () => void;
}

export function BookTable({
  books, isMobileLandscapeTable, roundBottom, getLibraryColor, getLocation, renderBookActions,
  renderSelection, onBookTitleClick, canEditBook, onBookDeleted,
}: BookTableProps) {
  const { t, translateDynamic } = useLanguage();
  const actionsHeader = <th key="actions" className="p-3 text-right">{t('thActions')}</th>;

  return (
    <>
      <div className="mobile-portrait-info-banner hidden items-center gap-2 bg-slate-50 border-b border-slate-200 px-4 py-2 text-xs text-slate-600">
        <Smartphone className="w-4 h-4 text-indigo-500 rotate-90 shrink-0" />
        <span>{t('orientationHint')}</span>
      </div>

      <div className="book-table-sticky" aria-hidden="true" inert />
      <div className={roundBottom ? "relative overflow-x-auto rounded-b-2xl" : "relative overflow-x-auto"}>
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
              {getLocation && (<th className="p-3 mobile-portrait-hidden">
                <span className="mobile-landscape-hidden">{t('thLocation')}</span>
                <span className="hidden mobile-landscape-only">{t('thLocationLandscape')}</span>
              </th>)}
              <th className="p-3 text-center mobile-portrait-hidden mobile-landscape-hidden">{t('thQuantity')}</th>
              <th className="p-3 mobile-portrait-hidden">
                <span className="mobile-landscape-hidden">{t('thYearEdition')}</span>
                <span className="hidden mobile-landscape-only">{t('thEditionIsbnLandscape')}</span>
              </th>
              {!isMobileLandscapeTable && actionsHeader}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {books.map((book) => {
              const location = getLocation?.(book);
              const libColor = getLibraryColor(book) || DEFAULT_LIBRARY_COLOR;

              const actionsCell = (
                <td key="actions" className="p-3 text-right">
                  <div className="flex flex-col items-end gap-1.5">
                    <BookQuantityControl book={book} onBookDeleted={onBookDeleted} compact="portrait" />

                    {renderBookActions(book)}
                    <BookQuantityControl book={book} onBookDeleted={onBookDeleted} compact="landscape" />
                  </div>
                </td>
              );

              return (
                <tr key={book.id} className="hover:bg-slate-50/80 transition">
                  <td className="p-3 text-center mobile-portrait-hidden">
                    <BookCoverImage
                      src={book.coverUrl}
                        loading="lazy"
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
                      {renderSelection?.(book)}
                      <BookOpen className="mt-0.5 size-4 shrink-0" style={{ color: libColor }} aria-hidden="true" />
                      <button type="button" onClick={() => onBookTitleClick(book)} title={t(canEditBook(book) ? 'editBookTooltip' : 'bookDetailTitle')}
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
                  {location && (<td className="p-3 mobile-portrait-hidden">
                    <div className="flex items-center gap-1.5 mobile-landscape-location">
                      <span className="contents mobile-landscape-location-line">
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0 inline-block"
                          style={{ backgroundColor: libColor }}
                        />
                        <span className="font-medium text-slate-800">{location.library || '?'}</span>
                      </span>
                      <span className="contents mobile-landscape-location-line">
                        <span><span className="mobile-landscape-hidden">&rarr; </span>{location.room || '?'} &rarr;</span>
                        <span className="font-semibold text-indigo-600">{location.shelf || '?'}</span>
                      </span>
                    </div>
                  </td>)}
                  <td className="p-3 text-center mobile-portrait-hidden mobile-landscape-hidden">
                    <BookQuantityControl book={book} onBookDeleted={onBookDeleted} />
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
    </>
  );
}
