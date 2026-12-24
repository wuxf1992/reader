import { createHash } from 'node:crypto';
import type { AppContext } from '../http/context.ts';
import { localizedHash, type RequestLocale } from '../lib/locale.ts';

export function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

export function digestKeys(db: AppContext['db'], bookId: string, revision: string | undefined, locale: RequestLocale) {
  const edition =
    revision ?? db.get<{ content_hash: string }>('SELECT content_hash FROM books WHERE id = ?', bookId)?.content_hash;
  // Legacy digests used personal corrections. Reuse only original-text digests for this edition.
  // Localize the prefix itself so exact lookups and GLOB scans share the same edition and language.
  const prefix = localizedHash(`raw:${sha256(edition ?? '')}:`, locale);
  return {
    pattern: prefix + '*',
    forText: (text: string) => prefix + sha256(text),
  };
}
