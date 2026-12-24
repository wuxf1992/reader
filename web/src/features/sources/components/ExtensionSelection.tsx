import '../styles/extension-selection.css';
import { useI18n } from '../../../shared/i18n/index.ts';
import type { ExtensionContent } from '../../../api/sources.ts';
import { Button } from '../../../ui/toolkit.tsx';
import { safeHttpUrl } from '../source-search-bridge.ts';

const INLINE_URL_RE = /(https?:\/\/[^\s<>"'`]+)/g;
const TRAILING_PUNCT_RE = /[),.;\uff0c\u3002\uff1b\uff01!]+$/;

/** Renders rule descriptions while turning safe http(s) site URLs into clean, clickable links. */
export function DescriptionText({ text }: { text: string }) {
  const parts = text.split(INLINE_URL_RE);
  if (parts.length === 1) return <p className="source-description">{text}</p>;
  return (
    <p className="source-description">
      {parts.map((part, index) => {
        if (index % 2 === 0) return part;
        const trailing = TRAILING_PUNCT_RE.exec(part)?.[0] ?? '';
        const candidate = trailing ? part.slice(0, -trailing.length) : part;
        if (!safeHttpUrl(candidate, 8192)) return part;
        return (
          <span key={`${index}:${candidate}`}>
            <a className="extension-inline-link" href={candidate} target="_blank" rel="noopener noreferrer">
              {candidate}
              <span aria-hidden="true"> ↗</span>
            </a>
            {trailing}
          </span>
        );
      })}
    </p>
  );
}

export function ExtensionSelection({
  content,
  busy,
  selected,
  onSelectAll,
  onClearSelected,
}: {
  content: ExtensionContent;
  busy: boolean;
  selected: Set<string>;
  onSelectAll(keys: string[]): void;
  onClearSelected(): void;
}) {
  const { t } = useI18n();
  const safeLinks = content.links?.filter((link) => safeHttpUrl(link.url, 8192)) ?? [];
  const hasBatchForm = content.forms.some((form) => form.selectionOnly || form.id === 'batch');
  const selectableKeys = new Set(
    hasBatchForm
      ? content.sections?.flatMap((section) =>
          section.items.flatMap((item) => (item.selectable && item.key ? [item.key] : [])),
        )
      : [],
  );
  const hiddenSelectedCount = hasBatchForm ? [...selected].filter((key) => !selectableKeys.has(key)).length : 0;
  return (
    <>
      {safeLinks.length > 0 && (
        <div className="extension-links">
          {safeLinks.map((link) => (
            <a className="button" key={link.url} href={link.url} target="_blank" rel="noopener noreferrer">
              {link.title}
            </a>
          ))}
        </div>
      )}
      {hasBatchForm && (selectableKeys.size > 0 || selected.size > 0) && (
        <div className="extension-links" role="group" aria-label={t('customSources.forms.batchSelection')}>
          <Button
            type="button"
            disabled={busy || [...selectableKeys].every((key) => selected.has(key))}
            onClick={() => onSelectAll([...selectableKeys])}
          >
            {t('customSources.forms.selectPage')}
          </Button>
          <Button type="button" disabled={busy || selected.size === 0} onClick={onClearSelected}>
            {t('customSources.forms.clearSelection')}
          </Button>
          {hiddenSelectedCount > 0 && (
            <small>{t('customSources.hiddenSelected', { count: hiddenSelectedCount })}</small>
          )}
        </div>
      )}
    </>
  );
}
