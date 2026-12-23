import { t, useI18n } from '../../../shared/i18n/index.ts';
import { Button, Callout, Segmented } from '../../../ui/toolkit.tsx';
import { Sheet } from '../../../ui/sheet.tsx';
import { Icon } from '../../../ui/icon.tsx';
import { useEffect, useState } from 'react';
import { useCover } from '../../../ui/use-cover.ts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { sourceChapterCount } from '../../../ui/source-results.ts';
import type { SourceEntry } from '../../../api/sources.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { sourceCoverUrl } from '../source-search-bridge.ts';
import { SourceOriginLinks } from './SourceOriginLinks.tsx';
import '../styles/book-detail.css';

export function SourceBookDetails({
  entry,
  sourceId,
  sourceName,
  inShelf,
  canPreview,
  onChapterCount,
}: {
  entry: SourceEntry;
  sourceId: string;
  sourceName: string | undefined;
  inShelf: boolean | undefined;
  canPreview: boolean;
  onChapterCount: (ref: string, count: number) => void;
}) {
  useI18n();
  const { api } = useRuntime();
  const queryClient = useQueryClient();
  const [failedCover, setFailedCover] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [descending, setDescending] = useState(true);
  const [openedDirectory, setDirectory] = useState<string | null>(null);
  const directoryId = JSON.stringify([sourceId, entry.ref]);
  const directoryOpen = openedDirectory === directoryId;
  const bookCover = entry.coverUrl?.startsWith('/api/v1/books/');
  const coverPath = bookCover ? entry.coverUrl : sourceCoverUrl(sourceId, entry);
  const userId = api.currentSession()?.user.id;
  const cover = useCover(api, coverPath, bookCover || !directoryOpen);
  useEffect(() => {
    if (!directoryOpen)
      void queryClient.cancelQueries({ queryKey: ['source-chapters', api.baseUrl, sourceId, entry.ref], exact: true });
    if (directoryOpen && !bookCover && coverPath)
      void queryClient.cancelQueries({ queryKey: ['book-cover', api.baseUrl, userId, coverPath], exact: true });
  }, [directoryOpen, queryClient, api.baseUrl, sourceId, entry.ref, userId, bookCover, coverPath]);
  const directory = useQuery({
    queryKey: ['source-chapters', api.baseUrl, sourceId, entry.ref],
    queryFn: ({ signal }) => api.sourceChapters(sourceId, entry.ref, { signal }),
    enabled: canPreview && directoryOpen,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    if (directory.data) onChapterCount(entry.ref, directory.data.length);
  }, [directory.data, entry.ref, onChapterCount]);
  const count = directory.data?.length ?? sourceChapterCount(entry);
  const chapters = descending ? directory.data?.slice().reverse() : directory.data;

  const description = entry.description?.trim() || t('sources.detail.noDescription');
  const long = description.length > 160;
  return (
    <article className="book-detail source-book-detail">
      <div className="source-book-detail-heading">
        <div className="source-book-detail-cover">
          {cover && cover !== failedCover ? (
            <img
              src={cover}
              alt={t('customSources.detail.coverAlt', { title: entry.title })}
              onError={() => setFailedCover(cover)}
            />
          ) : (
            <span>{t('customSources.detail.noCover')}</span>
          )}
        </div>
        <div className="source-book-detail-title">
          <h3>{entry.title}</h3>
          <p className="book-detail-author">
            {entry.authors?.join(t('sources.author.separator')) || t('sources.author.unknown')}
          </p>
          {inShelf !== undefined && (
            <span className="source-shelf-state">
              {inShelf ? t('customSources.detail.onShelf') : t('customSources.detail.offShelf')}
            </span>
          )}
        </div>
      </div>
      <dl>
        <dt>{t('sources.catalog.sourceLabel')}</dt>
        <dd>{entry.sourceName || sourceName || t('sources.search.noInfo')}</dd>
        <dt>{t('customSources.detail.latestChapter')}</dt>
        <dd>{entry.latestChapter || t('sources.search.noInfo')}</dd>
      </dl>
      <SourceOriginLinks entry={entry} />
      {canPreview && (
        <button
          type="button"
          className="source-directory-trigger"
          aria-label={t('customSources.detail.viewContents')}
          aria-haspopup="dialog"
          onClick={() => setDirectory(directoryId)}
        >
          <strong>{t('customSources.detail.chapterContents')}</strong>
          <span>
            {count === undefined
              ? t('customSources.detail.chapterCountUnavailable')
              : t('customSources.detail.chapterCount', { count: count })}
            <Icon name="chevron-right" size={18} aria-hidden="true" />
          </span>
        </button>
      )}
      {directoryOpen && (
        <Sheet
          onClose={() => setDirectory(null)}
          title={t('customSources.detail.chapterContents')}
          className="source-directory-modal"
          size="wide"
        >
          <section
            className="source-book-directory"
            aria-label={entry.title + t('customSources.detail.chapterContents')}
          >
            <div className="source-directory-heading">
              <div>
                <h3>{entry.title}</h3>
                <p>
                  {count === undefined
                    ? t('customSources.detail.chapterCountUnavailable')
                    : t('customSources.detail.chapterCount', { count: count })}
                </p>
              </div>
              <Segmented
                label={t('mediaAdmin.order.label')}
                value={descending ? 'desc' : 'asc'}
                onChange={(value) => setDescending(value === 'desc')}
                options={[
                  { value: 'desc', label: t('customSources.detail.descending') },
                  { value: 'asc', label: t('customSources.detail.ascending') },
                ]}
              />
            </div>
            {(directory.isPending || directory.isFetching) && <p role="status">{t('sources.search.loadingCatalog')}</p>}
            {directory.isError && (
              <Callout tone="error">
                {directory.error.message || t('sources.catalog.loadFailed')}
                <Button onClick={() => void directory.refetch()}>{t('customSources.detail.retryContents')}</Button>
              </Callout>
            )}
            {directory.data && (
              <>
                {!directory.data.length && <p>{t('customSources.detail.noChapters')}</p>}
                <ol
                  key={descending ? 'desc' : 'asc'}
                  tabIndex={0}
                  aria-label={t('customSources.detail.scrollChapters')}
                >
                  {chapters?.map((chapter) => (
                    <li key={chapter.id}>{chapter.title}</li>
                  ))}
                </ol>
              </>
            )}
          </section>
        </Sheet>
      )}
      <h4>{t('reader.chrome.description')}</h4>
      <p id="source-book-description" className="book-detail-description">
        {long && !expanded ? description.slice(0, 160) + '…' : description}
      </p>
      {long && (
        <Button
          aria-expanded={expanded}
          aria-controls="source-book-description"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? t('customSources.detail.collapseDescription') : t('customSources.detail.expandDescription')}
        </Button>
      )}
    </article>
  );
}
