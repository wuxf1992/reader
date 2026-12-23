import { t } from '../shared/i18n/index.ts';
import type { SourceEntry, SourcePage } from '../api/sources.ts';

export function mergePages(current: SourcePage | undefined, page: SourcePage): SourcePage {
  const items = new Map((current?.items ?? []).map((item) => [item.ref, item]));
  page.items.forEach((item) => {
    const previous = items.get(item.ref);
    items.set(item.ref, {
      ...previous,
      ...item,
      ...(previous?.metadata || item.metadata ? { metadata: { ...previous?.metadata, ...item.metadata } } : {}),
    });
  });
  const errors = new Map(
    [...(current?.errors ?? []), ...(page.errors ?? [])].map((error) => [error.source + ':' + error.code, error]),
  );
  return {
    ...page,
    items: sortSourceResults([...items.values()]),
    ...(errors.size ? { errors: [...errors.values()] } : {}),
  };
}

export interface SourceResultGroup {
  key: string;
  entry: SourceEntry;
  entries: SourceEntry[];
}
const normalize = (value: string) => value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase();
const normalizeTitle = (value: string) =>
  normalize(value).replace(
    /[\u300a\u300b\u300c\u300d\u300e\u300f·\uff1a:\uff0c,\u3002.!\uff01?\uff1f()\uff08\uff09]/gu,
    '',
  );

/** Group display rows, retaining every opaque reference for detail and acquisition. */
export function groupSourceResults(items: SourceEntry[], merge: boolean): SourceResultGroup[] {
  const groups = new Map<string, SourceResultGroup>(),
    refs = new Set<string>();
  for (const entry of items) {
    if (refs.has(entry.ref)) continue;
    refs.add(entry.ref);
    const title = normalizeTitle(entry.title),
      authors = [...new Set((entry.authors ?? []).map(normalize).filter(Boolean))].sort();
    // An absent author is not evidence that two identically named books are the same work.
    const key =
      merge && title && authors.length
        ? JSON.stringify(['book', title, authors])
        : JSON.stringify(['entry', entry.ref]);
    let group = groups.get(key);
    if (!group) {
      group = { key, entry, entries: [] };
      groups.set(key, group);
    }
    group.entries.push(entry);
  }
  return [...groups.values()];
}

/** The provider supplies query relevance; never interpret opaque book references. */
export function sortSourceResults(items: SourceEntry[]): SourceEntry[] {
  const order = (entry: SourceEntry) => {
    const value = entry.metadata?.searchOrder;
    return Array.isArray(value) && value.length === 2 && value.every(Number.isSafeInteger)
      ? (value as [number, number])
      : undefined;
  };
  return items.sort((a, b) => {
    const left = order(a),
      right = order(b);
    return (
      (left?.[0] ?? 4) - (right?.[0] ?? 4) ||
      (left && right ? a.title.localeCompare(b.title, 'zh-CN') || left[1] - right[1] : 0)
    );
  });
}

export function sourceChapterCount(entry: SourceEntry): number | undefined {
  const count = entry.metadata?.chapterCount;
  return typeof count === 'number' && Number.isSafeInteger(count) && count >= 0 ? count : undefined;
}
export function sourceChapterLabel(entry: SourceEntry): string {
  const count = sourceChapterCount(entry);
  return count === undefined
    ? t('customSources.detail.chapterCountUnavailable')
    : t('customSources.detail.chapterCount', { count: count });
}
export function withChapterCount(page: SourcePage | undefined, ref: string, count: number): SourcePage | undefined {
  return (
    page && {
      ...page,
      items: page.items.map((entry) =>
        entry.ref === ref ? { ...entry, metadata: { ...entry.metadata, chapterCount: count } } : entry,
      ),
    }
  );
}
