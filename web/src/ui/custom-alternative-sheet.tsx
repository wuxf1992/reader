import { t } from '../shared/i18n/index.ts';
import { useState } from 'react';
import { Sheet } from './sheet.tsx';
import { Button } from './toolkit.tsx';
import type { ChromeHandlers, ChromeState } from './reader-chrome.tsx';

export function AlternativeChapterSheet({
  chapters,
  state,
  handlers,
}: {
  chapters: NonNullable<ChromeState['alternativeChapters']>;
  state: ChromeState;
  handlers: ChromeHandlers;
}) {
  const [filter, setFilter] = useState('');
  const [focusId, setFocusId] = useState('');
  const query = filter.trim().normalize('NFKC').toLocaleLowerCase();
  const visible = query
    ? chapters.filter((chapter) => chapter.title.normalize('NFKC').toLocaleLowerCase().includes(query))
    : chapters;
  const selected = chapters.find((chapter) => chapter.id === state.alternativeChapter);
  const tabbable =
    visible.find((chapter) => chapter.id === focusId) ??
    visible.find((chapter) => chapter.id === selected?.id) ??
    visible[0];
  const disabled = state.switching || state.alternativeQualityBusy || !selected;

  return (
    <Sheet
      title={t('reader.chrome.pickChapter')}
      initiallyExpanded={chapters.length > 6}
      initialFocus=".alternative-preview h4"
      busy={!!state.switching}
      onClose={() => handlers.onCancelAlternative?.()}
      footer={
        <>
          {selected && (
            <p className="alternative-selection">
              {t('custom.reader.selected')}
              {selected.title}
            </p>
          )}
          {state.alternativeQuality && (
            <div role="status" className="chapter-quality alternative-selection">
              <strong>{t('custom.reader.chapterTextDownloaded')}</strong>
              <p>
                {state.alternativeQuality.characters} {t('custom.reader.characters')}
                {state.alternativeQuality.images} {t('custom.reader.images')}{' '}
                {(state.alternativeQuality.bytes / 1024).toFixed(1)} KiB · {state.alternativeQuality.elapsedMs} ms
              </p>
              <p>{t('custom.reader.completenessHasNotBeenVerified')}</p>
            </div>
          )}
          {state.alternativeQualityError && (
            <p role="alert" className="alternative-selection">
              {state.alternativeQualityError}
            </p>
          )}
          <Button disabled={disabled} onClick={() => handlers.onCheckAlternative?.()}>
            {state.alternativeQualityBusy ? t('reader.chrome.checking') : t('reader.chrome.check')}
          </Button>
          <Button className="primary" disabled={disabled} onClick={() => handlers.onSwitchSource?.()}>
            {t('reader.chrome.confirmSwitch')}
          </Button>
        </>
      }
    >
      <div className="alternative-preview">
        <h4 tabIndex={-1}>{state.alternativeTitle}</h4>
        {state.alternativeLatest && (
          <p>
            {t('customSources.detail.latestChapterPrefix')}
            {state.alternativeLatest}
          </p>
        )}
        {chapters.length > 12 && (
          <div className="field is-stacked">
            <input
              type="search"
              aria-label={t('custom.reader.searchChapters')}
              placeholder={t('custom.reader.searchChapters')}
              value={filter}
              onChange={(event) => setFilter(event.currentTarget.value)}
            />
          </div>
        )}
        {visible.length > 0 ? (
          <ul
            className="toc-list alternative-chapter-list"
            aria-label={t('custom.reader.availableChapters')}
            onKeyDown={(event) => {
              if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
              const rows = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
              const index = rows.indexOf(event.target as HTMLButtonElement);
              if (index < 0) return;
              event.preventDefault();
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? rows.length - 1
                    : index + (event.key === 'ArrowDown' ? 1 : -1);
              rows[Math.max(0, Math.min(rows.length - 1, next))]?.focus();
            }}
          >
            {visible.map((chapter) => (
              <li key={chapter.id}>
                <button
                  type="button"
                  aria-pressed={chapter.id === selected?.id}
                  tabIndex={chapter.id === tabbable?.id ? 0 : -1}
                  disabled={state.switching === true}
                  onFocus={() => setFocusId(chapter.id)}
                  onClick={() => handlers.onAlternativeChapter?.(chapter.id)}
                >
                  {chapter.title}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status">
            {chapters.length ? t('custom.reader.noMatchingChapters') : t('custom.reader.thisSourceHasNoAvailable')}
          </p>
        )}
      </div>
    </Sheet>
  );
}
