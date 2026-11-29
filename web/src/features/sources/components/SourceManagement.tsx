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
            类型
            <Select
              aria-label="管理类型"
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
                  {source.name.replace('（多源搜索）', '')}
                  {source.isDefault ? '（默认）' : !source.enabled ? '（已暂停）' : ''}
                </option>
              ))}
            </Select>
          </label>
        )}
        {admin && (
          <ActionMenu
            label="管理"
            text="设置"
            title="来源类型设置"
            items={[
              selected && {
                label: '基本设置',
                onSelect: () => navigate('/sources/manage/' + encodeURIComponent(selected.id), { state: returnState }),
              },
              selected && {
                label: selected.isDefault ? '取消默认' : '设为默认',
                disabled:
                  busy === selected.id ||
                  (!selected.isDefault && (!selected.enabled || !selected.descriptor?.capabilities.includes('search'))),
                onSelect: () => onUpdate(selected.id, { isDefault: !selected.isDefault }),
              },
              selected && {
                label: selected.enabled ? '暂停' : '启用',
                disabled: busy === selected.id,
                onSelect: () => onUpdate(selected.id, { enabled: !selected.enabled }),
              },
              { label: '添加来源类型', onSelect: () => navigate('/sources/manage/new', { state: returnState }) },
            ]}
          />
        )}
      </div>
      {!selected && <p className="muted">还没有来源，请在“设置”中添加来源类型。</p>}
      {selected && !selected.enabled && <p className="muted">此类型已暂停，在“设置”中启用后即可管理和使用。</p>}
      {selected?.descriptor?.credentialKeys?.length ? (
        <Link
          className="button"
          to={'/sources/' + encodeURIComponent(selected.id) + '/credentials'}
          state={returnState}
        >
          来源登录
        </Link>
      ) : null}
      {selected?.enabled && page ? (
        <SourceExtensionPage key={selected.id + ':' + page.id} embedded={{ sourceId: selected.id, pageId: page.id }} />
      ) : (
        selected?.enabled && <p className="muted">{selected.name}已启用，可在“搜书”或“浏览”中使用。</p>
      )}
    </div>
  );
}
