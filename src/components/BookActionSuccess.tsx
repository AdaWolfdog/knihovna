import catThumbsup from '../assets/cat-thumbsup.png';
import { useLanguage } from '../i18n';
import { ScannerDialog } from './ScannerDialog';

export type BookSuccessMessage = 'bookMoveSuccess' | 'booksMoveSuccess' | 'bookDeleteSuccess' | 'booksDeleteSuccess';

export function BookActionSuccess({ message, onClose }: { message: BookSuccessMessage; onClose: () => void }) {
  const { t } = useLanguage();

  return (
    <ScannerDialog title={t(message)} onClose={onClose}>
      <img src={catThumbsup} alt="" className="mx-auto my-3 size-28 object-contain" />
      <button
        type="button"
        className="w-full rounded-lg bg-indigo-600 px-3 py-2 font-semibold text-on-accent"
        onClick={onClose}
      >
        {t('closeTooltip')}
      </button>
    </ScannerDialog>
  );
}
