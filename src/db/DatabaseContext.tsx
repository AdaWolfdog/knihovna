import { createContext, useContext } from 'react';
import { db, type LibraryDatabase } from './db';

export interface DatabaseScope {
  db: LibraryDatabase;
  cloud: boolean;
  readOnly: boolean;
}

export const DatabaseContext = createContext<DatabaseScope | null>(null);

export function useDatabase() {
  return useContext(DatabaseContext) ?? { db, cloud: false, readOnly: false };
}
