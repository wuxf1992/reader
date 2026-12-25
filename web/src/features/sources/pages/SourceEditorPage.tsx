import { flushSync } from 'react-dom';
import { Select } from '../../../ui/select.tsx';
import { useEffect, useState, type FormEvent } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { SourceType } from '../../../api/sources.ts';
import { useSources, useSourceMutations, useSourceTypes } from '../hooks/sourceQueries.ts';
import { FloatingNotice } from '../../../ui/floating-notice.tsx';
import { ConfirmSheet } from '../../../ui/sheet.tsx';
import { Button, Callout } from '../../../ui/toolkit.tsx';
import { SourcesHeader, useSourceBack } from '../components/SourcesHeader.tsx';
import { inferChannel } from '../source-search-bridge.ts';
import { notify } from '../../../ui/notifications.ts';
import { t, useI18n } from '../../../shared/i18n/index.ts';

export function SourceEditorPage() {
  useI18n();
  const { sourceId } = useParams();
  const [searchParams] = useSearchParams();
  const { goBack } = useSourceBack('/sources?tab=sources');
  const presetType = !sourceId ? (searchParams.get('type') ?? '') : '';
  const presetName = !sourceId ? (searchParams.get('name') ?? '') : '';
  const sources = useSources();
  const types = useSourceTypes();
  const mutations = useSourceMutations();
  const source = sources.data?.find((item) => item.id === sourceId);
  const [typeKey, setTypeKey] = useState(source ? `${source.pluginId}/${source.sourceType}` : presetType);
  const [name, setName] = useState(source?.name ?? presetName);
  const [config, setConfig] = useState<Record<string, unknown>>(source?.config ?? {});
  const [raw, setRaw] = useState(JSON.stringify(source?.config ?? {}, null, 2));
  const [jsonError, setJsonError] = useState('');
  const [removing, setRemoving] = useState(false);
  useEffect(() => {
    // A refetch must not overwrite the draft; only selecting a different source resets it.
    setTypeKey(source ? `${source.pluginId}/${source.sourceType}` : presetType);
    setName(source?.name ?? presetName);
    setConfig(source?.config ?? {});
    setRaw(JSON.stringify(source?.config ?? {}, null, 2));
    setJsonError('');
    setRemoving(false);
  }, [sourceId, source?.id, presetType, presetName]);
  const type: SourceType | undefined =
    types.data?.find((item) => `${item.pluginId}/${item.id}` === typeKey) ??
    (source
      ? types.data?.find((item) => item.pluginId === source.pluginId && item.id === source.sourceType)
      : undefined);
  const activePluginId =
    source?.pluginId ?? type?.pluginId ?? (typeKey.includes('/') ? typeKey.slice(0, typeKey.indexOf('/')) : '');
  const activeSourceType =
    source?.sourceType ?? type?.id ?? (typeKey.includes('/') ? typeKey.slice(typeKey.indexOf('/') + 1) : '');
  const noun =
    activeSourceType === 'video-tv' ||
    activePluginId === 'reader.tv' ||
    // Keep "书源" on newly created non-TV sources for compatibility with existing tests.
    (Boolean(sourceId) && Boolean(activeSourceType) && inferChannel(activeSourceType) !== 'novel')
      ? t('mediaAdmin.resource.source')
      : t('sources.catalog.sourceLabel');
  if (sources.isPending || types.isPending)
    return <FloatingNotice message={t('customSources.management.loadingConfiguration')} busy />;
  const save = async (event: FormEvent) => {
    event.preventDefault();
    let value = config;
    if (!type?.configSchema?.properties) {
      try {
        value = JSON.parse(raw) as Record<string, unknown>;
        setJsonError('');
      } catch {
        setJsonError(t('sources.editor.jsonInvalid'));
        return;
      }
    } else {
      value = { ...config };
      for (const [key, field] of Object.entries(type.configSchema.properties)) {
        if (field.type !== 'array') continue;
        const current = value[key];
        if (typeof current === 'string') {
          value[key] = current
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
        } else if (Array.isArray(current)) {
          value[key] = current.map((item) => String(item).trim()).filter(Boolean);
        }
      }
    }
    try {
      await mutations.save.mutateAsync({
        id: sourceId ?? null,
        input: {
          name: name.trim(),
          config: value,
          ...(sourceId ? {} : { pluginId: type?.pluginId, sourceType: type?.id }),
        },
      });
      notify(
        sourceId ? t('customSources.editor.saved', { type: noun }) : t('customSources.editor.added', { type: noun }),
        { kind: 'success' },
      );
      goBack();
    } catch (reason) {
      setJsonError(reason instanceof Error ? reason.message : t('customSources.editor.saveFailed', { type: noun }));
    }
  };
  const setField = (key: string, value: unknown) => setConfig((previous) => ({ ...previous, [key]: value }));
  return (
    <div className="sources-screen">
      <SourcesHeader
        title={
          sourceId
            ? t('customSources.editor.editTitle', { type: noun })
            : t('customSources.editor.addTitle', { type: noun })
        }
        backTo="/sources?tab=sources"
      />
      <main className="sources-body">
        {sourceId && !source ? (
          <Callout tone="error">{t('sources.notFound')}</Callout>
        ) : (
          <form className="sources-card" onSubmit={save}>
            <label>
              {t('sources.editor.type')}
              <Select
                required
                disabled={!!sourceId}
                value={typeKey}
                onChange={(event) => {
                  setTypeKey(event.currentTarget.value);
                  setConfig({});
                  setRaw('{}');
                }}
              >
                <option value="" disabled>
                  {t('sources.editor.typePlaceholder')}
                </option>
                {types.data?.map((item) => (
                  <option key={`${item.pluginId}/${item.id}`} value={`${item.pluginId}/${item.id}`}>
                    {item.label} ({item.pluginId})
                  </option>
                ))}
              </Select>
            </label>
            <label>
              {t('sources.editor.name')}
              <input required value={name} onChange={(event) => setName(event.currentTarget.value)} />
            </label>
            {type?.configSchema?.properties ? (
              Object.entries(type.configSchema.properties).map(([key, field]) =>
                field.type === 'boolean' ? (
                  <label key={key} className="sources-consent">
                    <input
                      type="checkbox"
                      checked={config[key] === true}
                      onChange={(event) => setField(key, event.currentTarget.checked)}
                    />
                    {field.title ?? key}
                  </label>
                ) : field.enum ? (
                  <label key={key}>
                    {field.title ?? key}
                    <Select
                      value={String(config[key] ?? field.default ?? '')}
                      onChange={(event) => setField(key, event.currentTarget.value)}
                    >
                      {field.enum.map((value, index) => (
                        <option key={value} value={value}>
                          {field.enumNames?.[index] ?? value}
                        </option>
                      ))}
                    </Select>
                  </label>
                ) : field.type === 'array' ? (
                  <label key={key}>
                    {field.title ?? key}
                    <textarea
                      rows={4}
                      placeholder={t('customSources.editor.onePerLine')}
                      value={
                        Array.isArray(config[key])
                          ? config[key].map(String).join('\n')
                          : typeof config[key] === 'string'
                            ? config[key]
                            : Array.isArray(field.default)
                              ? field.default.map(String).join('\n')
                              : ''
                      }
                      onChange={(event) => setField(key, event.currentTarget.value)}
                    />
                  </label>
                ) : (
                  <label key={key}>
                    {field.title ?? key}
                    <input
                      type={field.type === 'number' || field.type === 'integer' ? 'number' : 'text'}
                      value={String(config[key] ?? field.default ?? '')}
                      onChange={(event) =>
                        setField(
                          key,
                          field.type === 'number' || field.type === 'integer'
                            ? Number(event.currentTarget.value)
                            : event.currentTarget.value,
                        )
                      }
                    />
                  </label>
                ),
              )
            ) : (
              <label>
                {t('sources.editor.json')}
                <textarea rows={8} value={raw} onChange={(event) => setRaw(event.currentTarget.value)} />
              </label>
            )}
            {jsonError && <Callout tone="error">{jsonError}</Callout>}
            {source?.descriptor?.credentialKeys?.length ? (
              <p className="muted">{t('sources.editor.credentialsHint')}</p>
            ) : null}
            <div className="sources-actions">
              <Button type="submit" className="primary" disabled={mutations.save.isPending}>
                {mutations.save.isPending ? t('sources.saving') : t('common.action.save')}
              </Button>
              <Button onClick={goBack}>{t('common.action.cancel')}</Button>
              {sourceId && (
                <Button className="danger" disabled={mutations.remove.isPending} onClick={() => setRemoving(true)}>
                  {t('sources.editor.remove')}
                </Button>
              )}
            </div>
          </form>
        )}
      </main>
      {removing && sourceId && (
        <ConfirmSheet
          danger
          busy={mutations.remove.isPending}
          title={t('sources.editor.remove')}
          text={t('customSources.editor.deleteConfirmation', { type: noun, name: source?.name ?? sourceId })}
          confirmText={t('sources.action.delete')}
          onCancel={() => setRemoving(false)}
          onConfirm={async () => {
            try {
              await mutations.remove.mutateAsync(sourceId);
              // Release the confirmation layer before the router handles Back.
              flushSync(() => setRemoving(false));
              goBack();
            } catch (reason) {
              notify(reason instanceof Error ? reason.message : t('sources.explore.deleteFailed'), { kind: 'error' });
            }
          }}
        />
      )}
    </div>
  );
}
