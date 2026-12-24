import type { ChromeHandlers, ChromeState } from './reader-chrome.tsx';
import { t } from '../shared/i18n/index.ts';
import { Button } from './toolkit.tsx';
import { Icon } from './icon.tsx';
import { Sheet } from './sheet.tsx';
import { CatalogFeedback } from './catalog-feedback.tsx';
import { AlternativeChapterSheet } from './custom-alternative-sheet.tsx';

export function SourceSwitch({ state, handlers }: { state: ChromeState; handlers: ChromeHandlers }) {
  if (!state.alternatives) return null;
  return (
    <Sheet title={t('reader.chrome.switchSource')} onClose={() => handlers.onCancelSwitch?.()}>
      <section className="source-switch" aria-label={t('reader.chrome.switchSource')}>
        <div className="segmented" role="group" aria-label={t('custom.reader.sourceGroup')}>
          <Button
            aria-pressed={state.alternativesPool !== 'backup'}
            disabled={state.switching === true}
            onClick={() => handlers.onAlternativePool?.('all')}
          >
            {t('customSources.pool.primary')}
          </Button>
          <Button
            aria-pressed={state.alternativesPool === 'backup'}
            disabled={state.switching === true}
            onClick={() => handlers.onAlternativePool?.('backup')}
          >
            {t('customSources.pool.backup')}
          </Button>
        </div>
        <div className="source-switch-status" role="status">
          <span>
            {state.alternativesSearching ? t('custom.reader.searchingSources') : t('reader.chrome.alternativesDone')}
          </span>
          <strong>
            {state.alternatives.items.length} {t('custom.reader.available')}
          </strong>
          {state.alternativesSearching && state.alternatives.batch && (
            <progress
              aria-label={t('reader.chrome.alternativesProgress')}
              max={Math.max(1, state.alternatives.batch.total)}
              value={state.alternatives.batch.completed}
            />
          )}
        </div>
        <p className="source-switch-hint">
          {state.alternativesPool === 'backup'
            ? t('custom.reader.backupSourcesMayUpdateMore')
            : t('custom.reader.primarySourcesAreSearchedBy')}
        </p>
        {!state.alternatives.items.length && !state.alternativesSearching && (
          <p className="catalog-empty">{t('reader.chrome.alternativesNone')}</p>
        )}
        <div className="source-switch-list">
          {state.alternatives.items.map((entry) => (
            <button
              type="button"
              className="source-switch-card"
              key={entry.ref}
              aria-label={t('reader.chrome.alternativeOpen', { name: entry.sourceName || entry.title })}
              disabled={state.switching === true}
              onClick={() => handlers.onAlternative?.(entry.ref, entry.title)}
            >
              <span className="source-switch-card-heading">
                <strong>{entry.sourceName || t('reader.chrome.unnamedSource')}</strong>
                <Icon name="chevron-right" />
              </span>
              <span className="source-switch-book">
                {entry.title}
                <span> · {entry.authors?.join(' / ') || t('reader.chrome.unknownAuthor')}</span>
              </span>
              <span className="source-switch-chapter">
                <span>{t('custom.reader.websiteUpdate')}</span>
                {entry.latestChapter || t('reader.chrome.noChapterInfo')}
              </span>
              {state.alternativeChecks?.[entry.ref] && (
                <span className="source-switch-chapter">
                  {t('reader.chrome.checked', { chapter: state.alternativeChecks[entry.ref]!.chapter })}
                  {state.alternativeChecks[entry.ref]!.quality
                    ? t('reader.chrome.checkedQuality', {
                        characters: t('reader.chrome.characters', {
                          count: state.alternativeChecks[entry.ref]!.quality!.characters,
                        }),
                        ms: state.alternativeChecks[entry.ref]!.quality!.elapsedMs,
                      })
                    : state.alternativeChecks[entry.ref]!.error}
                </span>
              )}
            </button>
          ))}
        </div>
        {!!state.alternatives.errors?.length && (
          <CatalogFeedback page={state.alternatives} merged compact searching={!!state.alternativesSearching} />
        )}
        {state.alternativeChapters && (
          <AlternativeChapterSheet chapters={state.alternativeChapters} state={state} handlers={handlers} />
        )}
      </section>
    </Sheet>
  );
}
