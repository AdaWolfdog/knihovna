import { useRef, useState, type ReactNode } from 'react';
import { Edit3, FolderInput, Info, RefreshCw, Trash2 } from 'lucide-react';
import { useLanguage } from '../i18n';
import type { TranslationKey } from '../i18n/locales/cs';
import { ScannerDialog } from './ScannerDialog';

function HelpInfoButton({ titleKey, children }: { titleKey: TranslationKey; children: ReactNode }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const title = t(titleKey);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        aria-label={t('scannerPanelHelp', { panel: title })}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="grid size-10 shrink-0 place-items-center rounded-lg text-slate-500 transition hover:bg-indigo-50 hover:text-indigo-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
        title={t('scannerPanelHelp', { panel: title })}
      >
        <Info className="size-4" aria-hidden="true" />
      </button>
      {open && (
        <ScannerDialog title={title} onClose={close} dismissOnBackdrop>
          <div className="mt-3 grid gap-3 text-sm leading-relaxed">{children}</div>
          <div className="mt-5 flex justify-end">
            <button type="button" className="rounded-lg border border-slate-200 px-3 py-2" onClick={close}>
              {t('closeTooltip')}
            </button>
          </div>
        </ScannerDialog>
      )}
    </>
  );
}

export function SectionHelpButton({ titleKey, helpKey }: { titleKey: TranslationKey; helpKey: TranslationKey }) {
  const { t } = useLanguage();
  return <HelpInfoButton titleKey={titleKey}><p>{t(helpKey)}</p></HelpInfoButton>;
}

const actionRows = [
  [RefreshCw, 'bookActionsHelpRefresh'],
  [FolderInput, 'bookActionsHelpMove'],
  [Edit3, 'bookActionsHelpEdit'],
  [Trash2, 'bookActionsHelpDelete'],
] as const;

export function BookActionsHelpButton() {
  const { t } = useLanguage();
  return (
    <HelpInfoButton titleKey="thActions">
      {actionRows.map(([Icon, labelKey]) => (
        <div key={labelKey} className="flex items-start gap-3">
          <Icon className="mt-0.5 size-4 shrink-0 text-slate-500" aria-hidden="true" />
          <p>{t(labelKey)}</p>
        </div>
      ))}
    </HelpInfoButton>
  );
}
