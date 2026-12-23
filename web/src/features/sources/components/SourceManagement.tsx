import { t, useI18n } from '../../../shared/i18n/index.ts';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { SourceInstance } from '../../../api/sources.ts';
import { Select } from '../../../ui/select.tsx';
import { ActionMenu } from '../../../ui/action-menu.tsx';
import { SourceExtensionPage } from '../pages/SourceExtensionPage.tsx';
import '../styles/management.css';

/** Source types share one management surface; their plugins own the rules and actions. */
export function SourceManagement({
  sources,
  admin,
  busy,
  onUpdate,
}: {
  sources: SourceInstance[];
  admin: boolean;
  busy: string | null;
  onUpdate(id: string, patch: Record<string, unknown>): void;
}) {
  useI18n();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const selected =
    sources.find((source) => source.id === params.get('manageSource')) ??
    sources.find((source) => source.isDefault) ??
    sources[0];
  const page = selected?.descriptor?.extensions?.pages?.[0];
  const returnState = { returnTo: location.pathname + location.search };
  return (
    <div className="source-manager">
      <div className="source-manager-heading">
        {selected && (
          <label>
            {t('stats.kinds')}
            <Select
              aria-label={t('customSources.management.typeLabel')}
              value={selected.id}
              onChange={(event) => {
                const id = event.currentTarget.value;
                setParams(
                  (previous) => {
                    const next = new URLSearchParams(previous);
                    next.set('manageSource', id);
                    return next;
                  },
                  { replace: true, state: location.state },
                );
              }}
            >
              {sources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.name.replace(/\uff08\u591a\u6e90\u641c\u7d22\uff09/g, '')}
                  {source.isDefault
                    ? t('sources.defaultSuffix')
                    : !source.enabled
                      ? t('customSources.management.pausedSuffix')
                      : ''}
                </option>
              ))}
            </Select>
          </label>
        )}
        {admin && (
          <ActionMenu
            label={t('sources.manage')}
            text={t('reader.chrome.settings')}
            title={t('customSources.management.typeSettings')}
            items={[
              selected && {
                label: t('sources.list.basicSettings'),
                onSelect: () => navigate('/sources/manage/' + encodeURIComponent(selected.id), { state: returnState }),
              },
              selected && {
                label: selected.isDefault ? t('sources.list.unsetDefault') : t('sources.list.setDefault'),
                disabled:
                  busy === selected.id ||
                  (!selected.isDefault && (!selected.enabled || !selected.descriptor?.capabilities.includes('search'))),
                onSelect: () => onUpdate(selected.id, { isDefault: !selected.isDefault }),
              },
              selected && {
                label: selected.enabled ? t('sources.list.pause') : t('sources.plugins.enable'),
                disabled: busy === selected.id,
                onSelect: () => onUpdate(selected.id, { enabled: !selected.enabled }),
              },
              {
                label: t('customSources.management.addType'),
                onSelect: () => navigate('/sources/manage/new', { state: returnState }),
              },
            ]}
          />
        )}
      </div>
      {!selected && <p className="muted">{t('customSources.management.noSources')}</p>}
      {selected && !selected.enabled && <p className="muted">{t('customSources.management.typePaused')}</p>}
      {selected?.descriptor?.credentialKeys?.length ? (
        <Link
          className="button"
          to={'/sources/' + encodeURIComponent(selected.id) + '/credentials'}
          state={returnState}
        >
          {t('customSources.management.sourceLogin')}
        </Link>
      ) : null}
      {selected?.enabled && page ? (
        <SourceExtensionPage key={selected.id + ':' + page.id} embedded={{ sourceId: selected.id, pageId: page.id }} />
      ) : (
        selected?.enabled && (
          <p className="muted">
            {selected.name}
            {t('customSources.management.enabledHint')}
          </p>
        )
      )}
    </div>
  );
}
