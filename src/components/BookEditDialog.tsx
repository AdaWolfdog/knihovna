import { useRef, useState } from 'react';
import { useDatabase } from '../db/DatabaseContext';
import { saveBookEdits, type Book, type BookEditFields } from '../db/db';
import { useLanguage } from '../i18n';
import { ManualBookModal } from './ManualBookModal';

interface BookEditDialogProps {
  book: Book;
  shelfName: string;
  onClose: () => void;
}

export function BookEditDialog({ book, shelfName, onClose }: BookEditDialogProps) {
  const { db, canEdit } = useDatabase();
  const { t } = useLanguage();
  const pending = useRef(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<'bookEditConflict' | 'bookEditUnavailable' | 'dbSaveError'>();

  const save = async (draft: BookEditFields) => {
    if (pending.current) return;

    pending.current = true;
    setSaving(true);
    setError(undefined);
    try {
      const result = await saveBookEdits(book, draft, canEdit, db);
      if (result === 'saved') onClose();
      else setError(result === 'conflict' ? 'bookEditConflict' : 'bookEditUnavailable');
    } catch (error) {
      console.error('Failed to save book edits:', error);
      setError('dbSaveError');
    } finally {
      pending.current = false;
      setSaving(false);
    }
  };

  return (
    <ManualBookModal
      initialData={book}
      shelfName={shelfName}
      readOnly={!canEdit(book.libraryId)}
      saving={saving}
      saveError={error && t(error)}
      onSave={save}
      onClose={onClose}
    />
  );
}
