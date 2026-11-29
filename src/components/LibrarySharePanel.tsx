import { useEffect, useState, type FormEvent } from 'react';
import { X } from 'lucide-react';
import type { LibraryManagement } from '../db/DatabaseContext';
import type { Membership, ShareRole } from '../firebase/cloudLibrary';
import { useLanguage, type TranslationKey } from '../i18n';

const control = 'min-w-0 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-sm';

export function LibrarySharePanel({ libraryId, name, management, onClose }: {
  libraryId: number;
  name: string;
  management: LibraryManagement;
  onClose: () => void;
}) {
  const { t } = useLanguage();
  const [members, setMembers] = useState<Membership[]>([]);
  const [emails, setEmails] = useState('');
  const [role, setRole] = useState<ShareRole>('reader');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<TranslationKey>();

  useEffect(() => management.watch(libraryId, setMembers, () => setMessage('cloudUnavailable')), [libraryId, management]);

  async function save(recipients: string[], permission: ShareRole | null) {
    if (busy) return false;
    setBusy(true);
    setMessage(undefined);
    try {
      await management.share(libraryId, recipients, permission);
      setMessage('cloudShareSaved');
      return true;
    } catch {
      setMessage('cloudUnavailable');
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const recipients = emails.split(',').map((email) => email.trim()).filter(Boolean);
    if (!recipients.length || recipients.some((email) => email.includes('/') || email.length > 254)) {
      setMessage('cloudInvalidEmail');
      return;
    }
    if (await save(recipients, role)) setEmails('');
  }

  return (
    <section aria-label={`${t('libraryShareAction')} · ${name}`}
      className="grid min-w-0 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-2 text-sm">
      <div className="flex items-center justify-between gap-2">
        <h4 className="font-semibold">{t('libraryShareAction')}</h4>
        <button type="button" onClick={onClose} className="p-1" aria-label={t('cancelBtn')}><X className="size-4" /></button>
      </div>
      <form className="grid min-w-0 gap-2" onSubmit={submit}>
        <label className="grid gap-1">
          {t('libraryShareEmails')}
          <input type="email" multiple className={control} required autoComplete="off" autoFocus
            value={emails} onChange={(event) => setEmails(event.target.value)} />
        </label>
        <label className="grid gap-1">
          {t('cloudRole')}
          <select className={control} value={role} onChange={(event) => setRole(event.target.value as ShareRole)}>
            <option value="reader">{t('cloudReader')}</option>
            <option value="editor">{t('cloudEditor')}</option>
          </select>
        </label>
        <button type="submit" disabled={busy} className="rounded-lg bg-indigo-600 px-2 py-1.5 text-on-accent disabled:opacity-50">
          {t('cloudSaveAccess')}
        </button>
      </form>
      {members.length > 0 && (
        <ul className="grid gap-2">
          {members.map((member) => (
            <li key={member.email} className="grid gap-1 border-t border-slate-200 pt-2">
              <span className="wrap-anywhere">{member.email}</span>
              <div className="flex flex-wrap gap-1">
                <select className={control} value={member.role} disabled={busy}
                  aria-label={`${t('cloudRole')} · ${member.email}`}
                  onChange={(event) => void save([member.email], event.target.value as ShareRole)}>
                  <option value="reader">{t('cloudReader')}</option>
                  <option value="editor">{t('cloudEditor')}</option>
                </select>
                <button type="button" className={control} disabled={busy} onClick={() => void save([member.email], null)}>
                  {t('cloudRemoveAccess')}
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {message && <p role={message === 'cloudShareSaved' ? 'status' : 'alert'}>{t(message)}</p>}
    </section>
  );
}
