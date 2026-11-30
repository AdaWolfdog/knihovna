import { useMemo, useState } from 'react';
import type { Book } from '../db/db';
import { useLanguage } from '../i18n';
import { sortBooks, type BookSortCriterion, type BookSortDirection } from '../services/bookSort';

const BOOK_PAGE_SIZE = 50;

export function useBookView(books: readonly Book[], scope: string | number = '') {
  const { language } = useLanguage();
  const [view, setView] = useState<'list' | 'gallery'>('list');
  const [pagination, setPagination] = useState({ scope, page: 1 });
  const [sortCriterion, setSortCriterion] = useState<BookSortCriterion>('title');
  const [sortDirection, setSortDirection] = useState<BookSortDirection>('asc');
  const collator = useMemo(() => new Intl.Collator(language === 'emoji' ? 'cs' : language, { numeric: true }), [language]);
  const sortedBooks = useMemo(
    () => sortBooks(books, sortCriterion, sortDirection, collator),
    [books, sortCriterion, sortDirection, collator],
  );

  const pageCount = Math.max(1, Math.ceil(sortedBooks.length / BOOK_PAGE_SIZE));
  const page = pagination.scope === scope ? Math.min(pagination.page, pageCount) : 1;
  const setPage = (nextPage: number) => setPagination({ scope, page: nextPage });
  const pageBooks = sortedBooks.slice((page - 1) * BOOK_PAGE_SIZE, page * BOOK_PAGE_SIZE);

  return {
    view, setView, sortCriterion, sortDirection, pageBooks, page, pageCount, setPage,
    setSortCriterion: (criterion: BookSortCriterion) => { setSortCriterion(criterion); setPage(1); },
    setSortDirection: (direction: BookSortDirection) => { setSortDirection(direction); setPage(1); },
  };
}
