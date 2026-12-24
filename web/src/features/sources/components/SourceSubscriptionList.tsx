import { formatApiError, formatDateTime, useI18n } from '../../../shared/i18n/index.ts';
import { Select } from '../../../ui/select.tsx';
import { describeError } from '../../../api/errors.ts';
import { notify } from '../../../ui/notifications.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { FloatingNotice } from '../../../ui/floating-notice.tsx';
import type { ChapterSubscription } from '../../../api/sources.ts';
import { Link } from 'react-router-dom';
import { useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { Callout } from '../../../ui/toolkit.tsx';

export function SourceSubscriptionList({
  subscriptions,
  busy,
  setBusy,
}: {
  subscriptions: UseQueryResult<ChapterSubscription[]>;
  busy: string | null;
  setBusy: (id: string | null) => void;
}) {
  const runtime = useRuntime();
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const mutateSubscription = async (id: string, patch?: { enabled?: boolean; intervalMinutes?: number }) => {
    setBusy(id);
    try {
      if (patch) await runtime.api.configureSubscription(id, patch);
      else await runtime.api.refreshPublication(id);
      await queryClient.invalidateQueries({ queryKey: ['subscriptions'] });
      notify(
        patch
          ? patch.enabled === undefined
            ? t('customSources.updates.intervalUpdated')
            : patch.enabled
              ? t('customSources.updates.enabled')
              : t('customSources.updates.disabled')
          : t('customSources.updates.checked'),
        { kind: 'success' },
      );
    } catch (reason) {
      notify(reason instanceof Error ? formatApiError(reason) : t('customSources.updates.actionFailed'), {
        kind: 'error',
      });
    } finally {
      setBusy(null);
    }
  };
  return (
    <section className="sources-card">
      <h2>{t('sources.tab.updates')}</h2>
      <p className="notice">{t('sources.updates.notice')}</p>
      {subscriptions.isPending && <FloatingNotice message={t('sources.updates.loading')} busy />}
      {subscriptions.error && (
        <Callout tone="error">
          {describeError(subscriptions.error)}
          <button className="button" type="button" onClick={() => void subscriptions.refetch()}>
            {t('mediaAdmin.folders.reload')}
          </button>
        </Callout>
      )}
      {subscriptions.isSuccess && !subscriptions.data.length && <p>{t('sources.updates.empty')}</p>}
      {(subscriptions.data ?? []).map((item) => (
        <article className="sources-row" key={item.bookId}>
          <div>
            <strong>{item.title}</strong>
            <small>
              {item.newChapters ? t('sources.updates.newChapters', { count: item.newChapters }) : ''}
              {t('sources.updates.lastSuccess', {
                time: item.lastSuccessAt ? formatDateTime(item.lastSuccessAt) : t('sources.updates.neverChecked'),
              })}
            </small>
            <small>
              {item.enabled
                ? t('sources.updates.nextCheck', { time: formatDateTime(item.nextCheckAt) })
                : t('sources.updates.off')}
              {item.lastError ? t('sources.updates.lastError', { error: item.lastError }) : ''}
            </small>
          </div>
          <div className="sources-actions">
            <label className="source-interval">
              {t('sources.updates.interval')}
              <Select
                aria-label={t('sources.updates.intervalLabel', { title: item.title })}
                value={item.intervalMinutes}
                disabled={!!busy}
                onChange={(event) =>
                  void mutateSubscription(item.bookId, { intervalMinutes: Number(event.currentTarget.value) })
                }
              >
                <option value="15">{t('sources.updates.interval.15m')}</option>
                <option value="60">{t('sources.updates.interval.1h')}</option>
                <option value="360">{t('sources.updates.interval.6h')}</option>
                <option value="1440">{t('sources.updates.interval.1d')}</option>
              </Select>
            </label>
            <button
              className="button"
              type="button"
              disabled={!!busy}
              onClick={() => void mutateSubscription(item.bookId, { enabled: !item.enabled })}
            >
              {item.enabled ? t('sources.updates.turnOff') : t('sources.updates.turnOn')}
            </button>
            <button
              className="button"
              type="button"
              disabled={!!busy}
              onClick={() => void mutateSubscription(item.bookId)}
            >
              {t('sources.updates.checkNow')}
            </button>
            <Link className="button" to={'/book/' + encodeURIComponent(item.bookId)}>
              {t('sources.action.read')}
            </Link>
          </div>
        </article>
      ))}
    </section>
  );
}
