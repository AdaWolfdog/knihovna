import { createContext, useContext } from 'react';
import { db, type LibraryDatabase } from './db';
import type { Membership, ShareRole } from '../firebase/cloudLibrary';

export interface LibraryManagement {
  owns: (id?: number) => boolean;
  create: (name: string, color: string) => Promise<string>;
  remove: (id: number) => Promise<void | 'cleanupPending'>;
  watch: (id: number, onChange: (members: Membership[]) => void, onError: () => void) => () => void;
  share: (id: number, emails: string[], role: ShareRole | null) => Promise<void>;
}

export interface DatabaseScope {
  db: LibraryDatabase;
  cloud: boolean;
  libraryManagement?: LibraryManagement;
  canEdit: (libraryId?: number) => boolean;
}

export const DatabaseContext = createContext<DatabaseScope | null>(null);

const alwaysEditable = () => true;

export function useDatabase() {
  const scope = useContext(DatabaseContext);
  return {
    db: scope?.db ?? db, cloud: scope?.cloud ?? false,
    canEdit: scope?.canEdit ?? alwaysEditable,
    libraryManagement: scope?.libraryManagement,
  };
}
