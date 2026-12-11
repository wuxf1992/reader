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
      title="选择阅读章节"
      initiallyExpanded={chapters.length > 6}
      initialFocus=".alternative-preview h4"
      busy={!!state.switching}
      onClose={() => handlers.onCancelAlternative?.()}
      footer={
        <>
          {selected && <p className="alternative-selection">已选：{selected.title}</p>}
          {state.alternativeQuality && (
            <div role="status" className="chapter-quality alternative-selection">
              <strong>已获取正文</strong>
              <p>
                {state.alternativeQuality.characters} 字符 · {state.alternativeQuality.images} 张图片 ·{' '}
                {(state.alternativeQuality.bytes / 1024).toFixed(1)} KiB · {state.alternativeQuality.elapsedMs} ms
              </p>
              <p>完整性未核验，发现缺段或串文请使用其他书源。</p>
            </div>
          )}
          {state.alternativeQualityError && (
            <p role="alert" className="alternative-selection">
              {state.alternativeQualityError}
            </p>
          )}
          <Button disabled={disabled} onClick={() => handlers.onCheckAlternative?.()}>
            {state.alternativeQualityBusy ? '正在检测正文…' : '检测所选章节 / 重试'}
          </Button>
          <Button className="primary" disabled={disabled} onClick={() => handlers.onSwitchSource?.()}>
            确认换源并阅读
          </Button>
        </>
      }
    >
      <div className="alternative-preview">
        <h4 tabIndex={-1}>{state.alternativeTitle}</h4>
        {state.alternativeLatest && <p>最新章节：{state.alternativeLatest}</p>}
        {chapters.length > 12 && (
          <div className="field is-stacked">
            <input
              type="search"
              aria-label="搜索章节"
              placeholder="搜索章节"
              value={filter}
              onChange={(event) => setFilter(event.currentTarget.value)}
            />
          </div>
        )}
        {visible.length > 0 ? (
          <ul
            className="toc-list alternative-chapter-list"
            aria-label="可选章节"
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
          <p role="status">{chapters.length ? '没有匹配的章节' : '这个来源没有可选章节'}</p>
        )}
      </div>
    </Sheet>
  );
}

