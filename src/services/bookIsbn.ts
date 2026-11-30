/**
 * Normalizes ISBN by stripping parenthesized notes (e.g. "(brož.)", "(váz.)"), hyphens, underscores, and spaces.
 */
export function normalizeIsbn(isbn: string): string {
  if (!isbn) return '';
  const withoutNotes = isbn.replace(/\(.*?\)/g, '');
  return withoutNotes.replace(/[-_ \s]/g, '').trim();
}

/**
 * Converts a 10-digit ISBN to a 13-digit ISBN (with '978' prefix and recalculated checksum).
 * If the input is already 13 digits or not a valid 10-digit ISBN, returns normalized clean ISBN.
 */
export function toIsbn13(isbnInput: string): string {
  const clean = normalizeIsbn(isbnInput);
  if (clean.length === 13) {
    return clean;
  }

  if (clean.length === 10) {
    const core = clean.substring(0, 9);
    if (/^\d{9}$/.test(core)) {
      const prefix = '978' + core;
      let sum = 0;
      for (let i = 0; i < 12; i++) {
        const digit = parseInt(prefix[i], 10);
        sum += i % 2 === 0 ? digit : digit * 3;
      }
      const checkDigit = (10 - (sum % 10)) % 10;
      return prefix + checkDigit.toString();
    }
  }

  return clean;
}

/**
 * Validates checksum of an ISBN-10 or ISBN-13 string.
 */
export function isValidIsbnChecksum(rawIsbn: string): boolean {
  const clean = normalizeIsbn(rawIsbn);

  // Validate ISBN-13
  if (clean.length === 13) {
    if (!/^\d{13}$/.test(clean)) return false;
    let sum = 0;
    for (let i = 0; i < 12; i++) {
      const digit = parseInt(clean[i], 10);
      sum += i % 2 === 0 ? digit : digit * 3;
    }
    const checkDigit = (10 - (sum % 10)) % 10;
    return checkDigit === parseInt(clean[12], 10);
  }

  // Validate ISBN-10
  if (clean.length === 10) {
    if (!/^\d{9}[\dX]$/i.test(clean)) return false;
    let sum = 0;
    for (let i = 0; i < 9; i++) {
      sum += parseInt(clean[i], 10) * (10 - i);
    }
    const lastChar = clean[9].toUpperCase();
    const checkValue = lastChar === 'X' ? 10 : parseInt(lastChar, 10);
    sum += checkValue;
    return sum % 11 === 0;
  }

  return false;
}

/** Returns the ISBN-13 key only for valid ISBNs, leaving ISBN-less records distinct. */
export function canonicalBookIsbn(rawIsbn: string): string | undefined {
  const isbn = normalizeIsbn(rawIsbn);
  if (isbn.length === 13 && !/^97[89]/.test(isbn)) return undefined;
  return isValidIsbnChecksum(isbn) ? toIsbn13(isbn) : undefined;
}
