import { t, useI18n } from '../../../shared/i18n/index.ts';
import type { ExtensionContent, ExtensionField, ExtensionForm } from '../../../api/sources.ts';
import { ActionMenu } from '../../../ui/action-menu.tsx';
import { Button } from '../../../ui/toolkit.tsx';
import { FormView, initialValues, type FormValues } from './ExtensionFormView.tsx';
import { safeHttpUrl } from '../source-search-bridge.ts';

const INLINE_URL_RE = /(https?:\/\/[^\s<>"'`]+)/g;
const TRAILING_PUNCT_RE = /[),.;\uff0c\u3002\uff1b\uff01!]+$/;

/** Renders rule descriptions while turning safe http(s) site URLs into clean, clickable links. */
function DescriptionText({ text }: { text: string }) {
  useI18n();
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

export function ExtensionContentView({
  content,
  scope,
  values,
  busy,
  selected,
  onChange,
  onSubmit,
  onSelectAction,
  onEdit,
  onToggleSelected,
  onSelectAll,
  onClearSelected,
}: {
  content: ExtensionContent;
  scope: string;
  values: Record<string, FormValues>;
  busy: boolean;
  selected: Set<string>;
  onChange(form: ExtensionForm, scope: string, key: string, value: unknown): void;
  onSubmit(form: ExtensionForm, values: FormValues, formKey: string): void;
  onSelectAction(field: ExtensionField, value: string, form: ExtensionForm, formKey: string): void;
  onEdit(form: ExtensionForm, formKey: string, title: string): void;
  onToggleSelected(key: string): void;
  onSelectAll(keys: string[]): void;
  onClearSelected(): void;
}) {
  useI18n();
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
  const editor = (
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
      {content.forms
        .filter((form) => !form.selectionOnly || selected.size > 0)
        .map((form) => {
          const key = `${scope}:form:${form.id}`;
          return (
            <section className="sources-card" key={key}>
              <FormView
                form={form}
                formKey={key}
                values={values[key] ?? initialValues(form)}
                busy={busy}
                selected={selected}
                onChange={(field, value) => onChange(form, key, field, value)}
                onSubmit={onSubmit}
                onSelectAction={onSelectAction}
              />
            </section>
          );
        })}
    </>
  );
  const output = (
    <>
      {content.sections?.map((section, sectionIndex) => (
        <section className="extension-section" key={`${scope}:section:${sectionIndex}`}>
          <h2>{section.title}</h2>
          {!section.items.length && section.emptyText && <p className="extension-empty">{section.emptyText}</p>}
          {section.items.map((item, itemIndex) => {
            const key = `${scope}:item:${sectionIndex}:${item.key ? `id:${item.key}` : itemIndex}`;
            const formKey = (form: ExtensionForm) => `${key}:form:${form.id}`;
            // A collapsible item's forms are its row actions: a ⋯ menu, never an in-place expansion.
            // A form with fields opens in a Sheet; a bare button form submits (confirming first if asked).
            const menu = item.collapsible
              ? (item.forms ?? []).map((form) =>
                  form.fields.length
                    ? {
                        label: form.title || form.submit,
                        disabled: busy,
                        onSelect: () => onEdit(form, formKey(form), item.title),
                      }
                    : {
                        label: form.submit,
                        danger: !!form.confirm,
                        disabled: busy,
                        onSelect: () => onSubmit(form, values[formKey(form)] ?? initialValues(form), formKey(form)),
                      },
                )
              : [];
            return (
              <article className="sources-card extension-item" key={key}>
                <div className="extension-item-heading">
                  <div>
                    {item.selectable && item.key && (
                      <input
                        type="checkbox"
                        aria-label={t('sources.extension.select', { title: item.title })}
                        checked={selected.has(item.key)}
                        onChange={() => onToggleSelected(item.key!)}
                      />
                    )}
                    <h3>{item.title}</h3>
                    {item.description && <DescriptionText text={item.description} />}
                  </div>
                  {item.collapsible && (
                    <ActionMenu
                      label={t('sources.manage')}
                      title={t('sources.manageTitle', { name: item.title })}
                      items={menu}
                    />
                  )}
                </div>
                {!item.collapsible && !!item.forms?.length && (
                  <div className="extension-actions">
                    {item.forms.map((form) => (
                      <FormView
                        key={formKey(form)}
                        form={form}
                        formKey={formKey(form)}
                        values={values[formKey(form)] ?? initialValues(form)}
                        busy={busy}
                        selected={selected}
                        onChange={(field, value) => onChange(form, formKey(form), field, value)}
                        onSubmit={onSubmit}
                        onSelectAction={onSelectAction}
                      />
                    ))}
                  </div>
                )}
              </article>
            );
          })}
        </section>
      ))}
      {content.outputs?.map((output) => (
        <details className="sources-card extension-output" open key={`${scope}:output:${output.title}`}>
          <summary>{output.title}</summary>
          <pre tabIndex={0} aria-label={output.title} data-format={output.format}>
            {output.text}
          </pre>
        </details>
      ))}
    </>
  );
  return content.layout === 'workbench' ? (
    <div className="extension-workbench">
      <div className="extension-workbench-editor">{editor}</div>
      <div className="extension-workbench-output">{output}</div>
    </div>
  ) : (
    <>
      {editor}
      {output}
    </>
  );
}
