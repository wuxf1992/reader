import { t, formatApiError, useI18n } from '../../../shared/i18n/index.ts';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Navigate, useParams, useSearchParams } from 'react-router-dom';
import type { ExtensionContent, ExtensionField, ExtensionForm, ExtensionPage } from '../../../api/sources.ts';
import { ApiError } from '../../../api/errors.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { useAuthStore } from '../../../shared/stores/auth.store.ts';
import { ActionMenu } from '../../../ui/action-menu.tsx';
import { ConfirmSheet, Sheet } from '../../../ui/sheet.tsx';
import { FloatingNotice } from '../../../ui/floating-notice.tsx';
import { Button } from '../../../ui/toolkit.tsx';
import { SourcesHeader } from '../components/SourcesHeader.tsx';
import { FormView, initialValues, type FormValues } from '../components/ExtensionFormView.tsx';
import { safeHttpUrl } from '../source-search-bridge.ts';
import { SourcePlaybackPlayer } from '../components/SourcePlaybackPlayer.tsx';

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

function ContentView({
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

export function SourceExtensionPage({ embedded }: { embedded?: { sourceId: string; pageId: string } } = {}) {
  useI18n();
  const route = useParams();
  const [params] = useSearchParams();
  if ((embedded?.sourceId ?? route.sourceId) === 'tv-video' && (embedded?.pageId ?? route.pageId) === 'tv') {
    const next = new URLSearchParams();
    if (params.get('tab') === 'live') next.set('tab', 'live');
    if (params.get('q')) next.set('q', params.get('q')!);
    return <Navigate to={'/tv' + (next.size ? '?' + next.toString() : '')} replace />;
  }
  return <SourceExtensionScreen {...(embedded ? { embedded } : {})} />;
}

function SourceExtensionScreen({ embedded }: { embedded?: { sourceId: string; pageId: string } } = {}) {
  const runtime = useRuntime();
  const { t } = useI18n();
  const { api } = runtime;
  const route = useParams();
  const sourceId = embedded?.sourceId ?? route.sourceId;
  const pluginId = route.pluginId;
  const pageId = embedded?.pageId ?? route.pageId ?? '';
  const [searchParams] = useSearchParams();
  const linkedTab = searchParams.get('tab') ?? '';
  const linkedSearch = useRef<{ query: string; site: string } | null>(
    searchParams.get('q')?.trim()
      ? { query: searchParams.get('q')!.trim(), site: searchParams.get('site') ?? '' }
      : null,
  );
  const admin = useAuthStore((state) => state.verifiedUser?.role === 'admin');
  const queryClient = useQueryClient();
  const owner = sourceId ? `source:${sourceId}` : `plugin:${pluginId}`;
  const queryKey = ['source-extension', api.baseUrl, owner, pageId];
  const pageQuery = useQuery({
    queryKey,
    queryFn: () => (sourceId ? api.sourcePage(sourceId, pageId) : api.pluginPage(pluginId!, pageId)),
    enabled: Boolean(pageId && (sourceId || admin)),
  });
  const action = useMutation({
    mutationFn: ({ id, values }: { id?: string; values?: FormValues }) =>
      sourceId ? api.sourcePage(sourceId, pageId, id, values) : api.pluginPage(pluginId!, pageId, id, values),
  });
  const page = pageQuery.data as ExtensionPage | undefined;
  const [activeTab, setActiveTab] = useState('');
  const [values, setValues] = useState<Record<string, FormValues>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<{ form: ExtensionForm; key: string; title: string } | null>(null);
  const [error, setError] = useState('');
  const [noticeTab, setNoticeTab] = useState('');
  const [confirmation, setConfirmation] = useState<{ form: ExtensionForm; values: FormValues; key: string } | null>(
    null,
  );
  const busy = action.isPending;
  const tabs = page?.tabs ?? [];
  const selectedTab = useMemo(() => tabs.find((tab) => tab.id === activeTab), [tabs, activeTab]);
  const visibleTabs = tabs.filter(
    (tab) => tab.purpose !== 'tool' && (!embedded || !tabs.some((item) => item.purpose === 'manage') || tab.purpose),
  );
  const toolTabs = tabs.filter((tab) => tab.purpose === 'tool');
  useEffect(() => {
    setActiveTab('');
    setValues({});
    setSelected(new Set());
    setEditing(null);
    setError('');
    setNoticeTab('');
    setConfirmation(null);
  }, [owner, pageId]);
  useEffect(() => {
    if (!page) return;
    setActiveTab((current) => {
      if (current) return tabs.some((tab) => tab.id === current) ? current : (tabs[0]?.id ?? '');
      if (linkedTab && tabs.some((tab) => tab.id === linkedTab)) return linkedTab;
      const manageTab = embedded && tabs.find((tab) => tab.purpose === 'manage');
      if (manageTab) return manageTab.id;
      return page.activeTab ?? tabs[0]?.id ?? '';
    });
    setNoticeTab((current) => current || page.activeTab || tabs[0]?.id || '');
  }, [page, tabs]);
  // On a narrow screen the tab row scrolls sideways; keep the selected tab in view (a page
  // may open on its last tab), moving only the row, never the page.
  useEffect(() => {
    const button = document.getElementById(`extension-tab-${activeTab}`),
      list = button?.parentElement;
    if (!button || !list) return;
    const left = button.offsetLeft - list.offsetLeft,
      right = left + button.offsetWidth;
    if (left < list.scrollLeft) list.scrollLeft = left;
    else if (right > list.scrollLeft + list.clientWidth) list.scrollLeft = right - list.clientWidth;
  }, [activeTab, tabs.length]);
  const updateValue = (form: ExtensionForm, key: string, field: string, value: unknown) =>
    setValues((previous) => {
      const base = previous[key] ?? initialValues(form);
      return { ...previous, [key]: { ...base, [field]: value } };
    });
  const toggleSelected = (key: string) =>
    setSelected((previous) => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  const selectAll = (keys: string[]) => setSelected((previous) => new Set([...previous, ...keys]));
  const clearSelected = () => setSelected(new Set());
  const execute = async (
    id?: string,
    payload?: FormValues,
    submission?: { key: string; form: ExtensionForm },
    tabId = activeTab,
  ) => {
    setError('');
    try {
      const request: { id?: string; values?: FormValues } = {};
      if (id !== undefined) request.id = id;
      if (payload !== undefined) request.values = payload;
      const next = await action.mutateAsync(request);
      queryClient.setQueryData(queryKey, next);
      if (next.activeTab && next.activeTab !== activeTab) setValues({});
      if (next.activeTab) setActiveTab(next.activeTab);
      if (submission?.form.selectionOnly) setSelected(new Set());
      if (submission)
        setValues((previous) => {
          const copy = { ...previous };
          delete copy[submission.key];
          return copy;
        });
      if (submission) setEditing((current) => (current?.key === submission.key ? null : current));
      setNoticeTab(next.activeTab ?? tabId);
      setConfirmation(null);
      return true;
    } catch (reason) {
      if (reason instanceof ApiError && reason.isAuthFailure) void api.signOut();
      else setError(reason instanceof Error ? reason.message : t('sources.extension.actionFailed'));
      if (submission)
        setValues((previous) => {
          const current = { ...(previous[submission.key] ?? initialValues(submission.form)) };
          for (const field of submission.form.fields) if (field.type === 'password') current[field.key] = '';
          return { ...previous, [submission.key]: current };
        });
      return false;
    }
  };
  useEffect(() => {
    const pending = linkedSearch.current;
    if (!pending || !page) return;
    const hasSearchForm =
      page.forms.some((form) => form.id === 'search') ||
      (page.tabs ?? []).some((tab) => tab.forms.some((form) => form.id === 'search'));
    if (!hasSearchForm) return;
    linkedSearch.current = null;
    void execute('search', { query: pending.query, site: pending.site });
  }, [page]); // eslint-disable-line react-hooks/exhaustive-deps
  const selectTab = (tab: (typeof tabs)[number]) => {
    if (busy) return;
    setActiveTab(tab.id);
    if (tab.loadAction) void execute(tab.loadAction, undefined, undefined, tab.id);
  };
  const submit = (form: ExtensionForm, formValues: FormValues, formKey: string) => {
    if (form.selectionOnly && selected.size === 0) return;
    const payload = form.selectionOnly || form.id === 'batch' ? { ...formValues, ids: [...selected] } : formValues;
    if (form.confirm) setConfirmation({ form, values: payload, key: formKey });
    else void execute(form.id, payload, { key: formKey, form });
  };
  const selectAction = (field: ExtensionField, value: string, form: ExtensionForm, formKey: string) => {
    if (!field.changeAction) return;
    const previous = values[formKey]?.[field.key] ?? initialValues(form)[field.key];
    void execute(field.changeAction, { ...(values[formKey] ?? initialValues(form)), [field.key]: value }).then((ok) => {
      if (!ok) updateValue(form, formKey, field.key, previous);
    });
  };
  if (!sourceId && !admin)
    return (
      <div className={embedded ? 'extension-screen' : 'sources-screen extension-screen'}>
        <FloatingNotice message={t('sources.extension.adminOnly')} error />
      </div>
    );
  if (pageQuery.isPending)
    return (
      <div className="sources-screen extension-screen">
        <FloatingNotice message={t('sources.extension.loading')} busy />
        <main className="sources-body" />
      </div>
    );
  if (pageQuery.error)
    return (
      <div className="sources-screen extension-screen">
        <main className="sources-body">
          <p className="notice error">
            {pageQuery.error instanceof Error ? formatApiError(pageQuery.error) : t('sources.extension.loadFailed')}
          </p>
        </main>
      </div>
    );
  if (!page) return null;
  const status = busy
    ? t('sources.extension.processing')
    : error || (noticeTab === activeTab ? (page.notice ?? '') : '');
  const statusError = Boolean(error || (!busy && page.noticeKind === 'error'));
  const Body = embedded ? 'div' : 'main';
  return (
    <div className={embedded ? 'extension-screen source-manager-content' : 'sources-screen extension-screen'}>
      {!embedded && (
        <SourcesHeader
          title={page.title}
          backTo={sourceId ? '/sources?tab=sources' : '/sources?tab=plugins'}
          actions={
            <Button disabled={busy} onClick={() => void execute()}>
              {t('sources.action.refresh')}
            </Button>
          }
        />
      )}
      {tabs.length > 0 && (
        <div className="extension-toolbar">
          <div className="extension-tabs" role="tablist" aria-label={t('sources.extension.tabsLabel')}>
            {visibleTabs.map((tab, index) => (
              <button
                type="button"
                key={tab.id}
                id={`extension-tab-${tab.id}`}
                role="tab"
                aria-selected={activeTab === tab.id}
                aria-controls={`extension-panel-${tab.id}`}
                tabIndex={activeTab === tab.id ? 0 : -1}
                aria-disabled={busy}
                onClick={() => selectTab(tab)}
                onKeyDown={(event) => {
                  if (busy) return;
                  let next = index;
                  if (event.key === 'ArrowRight') next = (index + 1) % visibleTabs.length;
                  else if (event.key === 'ArrowLeft') next = (index + visibleTabs.length - 1) % visibleTabs.length;
                  else if (event.key === 'Home') next = 0;
                  else if (event.key === 'End') next = visibleTabs.length - 1;
                  else return;
                  event.preventDefault();
                  const nextTab = visibleTabs[next]!;
                  if (nextTab.id !== activeTab) selectTab(nextTab);
                  document.getElementById(`extension-tab-${nextTab.id}`)?.focus({ preventScroll: true });
                }}
              >
                {tab.title}
              </button>
            ))}
          </div>
          {toolTabs.length > 0 && (
            <ActionMenu
              label={t('customSources.extension.tools')}
              text={t('reader.speech.more')}
              items={toolTabs.map((tab) => ({
                label: tab.title,
                checked: activeTab === tab.id,
                disabled: busy,
                onSelect: () => selectTab(tab),
              }))}
            />
          )}
        </div>
      )}
      {status && <FloatingNotice message={status} busy={busy} error={statusError} kind="success" />}
      <Body className="sources-body" aria-busy={busy} tabIndex={-1}>
        {page.description && <p className="extension-description">{page.description}</p>}
        {page.playback && (
          <SourcePlaybackPlayer key={page.playback.path} playback={page.playback} baseUrl={api.baseUrl} />
        )}
        <ContentView
          content={page}
          scope="page"
          values={values}
          busy={busy}
          selected={selected}
          onChange={updateValue}
          onSubmit={submit}
          onSelectAction={selectAction}
          onEdit={(form, key, title) => setEditing({ form, key, title })}
          onToggleSelected={toggleSelected}
          onSelectAll={selectAll}
          onClearSelected={clearSelected}
        />
        {selectedTab && (
          <div
            role={selectedTab.purpose === 'tool' ? 'region' : 'tabpanel'}
            id={`extension-panel-${selectedTab.id}`}
            aria-label={selectedTab.purpose === 'tool' ? selectedTab.title : undefined}
            aria-labelledby={selectedTab.purpose === 'tool' ? undefined : `extension-tab-${selectedTab.id}`}
            tabIndex={-1}
          >
            {selectedTab.purpose === 'tool' && <h2>{selectedTab.title}</h2>}
            {selectedTab.description && <p className="extension-description">{selectedTab.description}</p>}
            <ContentView
              content={selectedTab}
              scope={`tab:${selectedTab.id}`}
              values={values}
              busy={busy}
              selected={selected}
              onChange={updateValue}
              onSubmit={submit}
              onSelectAction={selectAction}
              onEdit={(form, key, title) => setEditing({ form, key, title })}
              onToggleSelected={toggleSelected}
              onSelectAll={selectAll}
              onClearSelected={clearSelected}
            />
          </div>
        )}
      </Body>
      {editing && (
        <Sheet
          title={editing.title}
          subtitle={editing.form.title}
          busy={busy}
          size={editing.form.fields.length === 1 && editing.form.fields[0]!.type !== 'textarea' ? 'compact' : 'regular'}
          onClose={() => setEditing(null)}
        >
          <div className="extension-sheet-form">
            <FormView
              key={editing.key}
              form={{ ...editing.form, title: '' }}
              formKey={editing.key}
              values={values[editing.key] ?? initialValues(editing.form)}
              busy={busy}
              selected={selected}
              onChange={(field, value) => updateValue(editing.form, editing.key, field, value)}
              onSubmit={submit}
              onSelectAction={selectAction}
            />
          </div>
        </Sheet>
      )}
      {confirmation && (
        <ConfirmSheet
          title={t('sources.extension.confirmTitle')}
          text={confirmation.form.confirm ?? ''}
          confirmText={t('sources.extension.confirmAction', { action: confirmation.form.submit })}
          cancelText={t('common.action.cancel')}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => void execute(confirmation.form.id, confirmation.values, confirmation)}
        />
      )}
    </div>
  );
}
