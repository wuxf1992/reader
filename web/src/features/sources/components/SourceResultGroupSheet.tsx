import { Sheet } from '../../../ui/sheet.tsx';
import type { SourceEntry } from '../../../api/sources.ts';
import { useI18n } from '../../../shared/i18n/index.ts';
import { Button } from '../../../ui/toolkit.tsx';
import { sourceChapterLabel, type SourceResultGroup } from '../../../ui/source-results.ts';
import { useNavigate } from 'react-router-dom';
import type { useSourceShelf } from '../hooks/useSourceShelf.ts';

export function SourceResultGroupSheet({
  activeGroup,
  sourceName,
  hasChapters,
  onClose,
  setDetail,
  bookIdFor,
  acquireEntry,
  acquiring,
}: Pick<ReturnType<typeof useSourceShelf>, 'bookIdFor' | 'acquireEntry' | 'acquiring'> & {
  activeGroup: SourceResultGroup;
  sourceName: string | undefined;
  hasChapters: boolean;
  onClose: () => void;
  setDetail: (entry: SourceEntry) => void;
}) {
  const { t } = useI18n();
  const navigate = useNavigate();
  return (
    <Sheet onClose={onClose} title={t('sources.search.groupSheetTitle')}>
      <div className="sheet-form">
        <p>{t('customSources.groupSummary', { title: activeGroup.entry.title, count: activeGroup.entries.length })}</p>
        {activeGroup.entries.map((entry) => {
          const option = entry.options?.[0];
          const shelfBookId = bookIdFor(entry);
          return (
            <article className="catalog-source-item" key={entry.ref}>
              <div>
                <strong>{entry.sourceName ?? sourceName}</strong>
                <p className="source-description">
                  {hasChapters && <>{sourceChapterLabel(entry)} · </>}
                  {t('customSources.latestChapter', { chapter: entry.latestChapter || t('sources.search.noInfo') })}
                </p>
              </div>
              <div className="sources-actions">
                <Button className="button" onClick={() => setDetail(entry)}>
                  {t('sources.action.details')}
                </Button>
                {shelfBookId ? (
                  <Button className="primary" onClick={() => navigate(`/book/${encodeURIComponent(shelfBookId)}`)}>
                    {t('stats.kind.reading')}
                  </Button>
                ) : (
                  <Button
                    className="primary"
                    disabled={option?.available === false || acquiring}
                    onClick={() => acquireEntry(entry, option?.id)}
                  >
                    {option?.label ?? t('sources.action.addToShelf')}
                  </Button>
                )}
              </div>
            </article>
          );
        })}
      </div>
    </Sheet>
  );
}
