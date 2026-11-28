import { createContext, useContext } from 'react';
import { db, type LibraryDatabase } from './db';

export interface DatabaseScope {
  db: LibraryDatabase;
  cloud: boolean;
  canEdit: (libraryId?: number) => boolean;
}

export const DatabaseContext = createContext<DatabaseScope | null>(null);

const alwaysEditable = () => true;

export function useDatabase() {
  const scope = useContext(DatabaseContext);
  return {
    db: scope?.db ?? db, cloud: scope?.cloud ?? false,
    canEdit: scope?.canEdit ?? alwaysEditable,
  };
}
