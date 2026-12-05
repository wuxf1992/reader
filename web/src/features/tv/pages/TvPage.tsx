import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import type { ExtensionForm, ExtensionPage } from '../../../api/sources.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { useMediaEnabled } from '../../../shared/stores/features.ts';
import { useAuthStore } from '../../../shared/stores/auth.store.ts';
import { SourcePlaybackPlayer } from '../../sources/components/SourcePlaybackPlayer.tsx';
import { Button } from '../../../ui/toolkit.tsx';
import { Select } from '../../../ui/select.tsx';
import { Icon } from '../../../ui/icon.tsx';
import { BusyIndicator } from '../../../ui/busy.tsx';
import '../styles/tv.css';

type PageItem = NonNullable<ExtensionPage['sections']>[number]['items'][number];
const siteChoices = (page?: ExtensionPage) =>
  page?.tabs
    ?.find((t) => t.id === 'search')
    ?.forms.find((f) => f.id === 'search')
    ?.fields.find((f) => f.key === 'site')?.options ?? [];

export function TvPage() {
  const { api } = useRuntime(),
    enabled = useMediaEnabled();
  const admin = useAuthStore((s) => s.verifiedUser?.role === 'admin');
  const [params, setParams] = useSearchParams();
  const mode = params.get('tab') === 'live' ? 'live' : params.get('tab') === 'sources' ? 'sources' : 'vod';
  const sources = useQuery({ queryKey: ['sources', api.baseUrl], queryFn: () => api.sources(), enabled });
  const source = sources.data?.find((s) => s.enabled && s.pluginId === 'reader.tv' && s.sourceType === 'video-tv');
  const bootstrap = useQuery({
    queryKey: ['tv-page', api.baseUrl, source?.id],
    queryFn: () => api.sourcePage(source!.id, 'tv'),
    enabled: !!source && enabled,
    retry: false,
  });
  const [site, setSite] = useState('bttwoo'),
    [query, setQuery] = useState(params.get('q') ?? '');
  const [category, setCategory] = useState('1');
  const [results, setResults] = useState<ExtensionPage>(),
    [episodes, setEpisodes] = useState<ExtensionPage>();
  const [live, setLive] = useState<ExtensionPage>(),
    [liveSource, setLiveSource] = useState('xc-live'),
    [group, setGroup] = useState(''),
    [channelQuery, setChannelQuery] = useState('');
  const [playback, setPlayback] = useState<ExtensionPage['playback']>();
  const [busy, setBusy] = useState(''),
    [error, setError] = useState('');
  const [configText, setConfigText] = useState(''),
    [configNotice, setConfigNotice] = useState('');
  const generation = useRef(0);
  useEffect(() => {
    setConfigText(Array.isArray(source?.config?.configUrls) ? source.config.configUrls.join('\n') : '');
  }, [source?.id]);
  async function run(action: string, values: Record<string, unknown>, label: string) {
    if (!source) return;
    const n = ++generation.current;
    setBusy(label);
    setError('');
    try {
      const next = await api.sourcePage(source.id, 'tv', action, values);
      if (generation.current !== n) return;
      if (action === 'live' || action === 'live-play') setLive(next);
      else if (action === 'episodes' || action === 'play') setEpisodes(next);
      else {
        setResults((previous) =>
          Number(values.round ?? 0) > 0 && previous
            ? {
                ...next,
                sections: [
                  {
                    title: '搜索结果',
                    items: [...(previous.sections?.[0]?.items ?? []), ...(next.sections?.[0]?.items ?? [])],
                  },
                ],
              }
            : next,
        );
        setEpisodes(undefined);
      }
      if (next.playback) setPlayback(next.playback);
      return next;
    } catch (reason) {
      if (generation.current === n) setError(reason instanceof Error ? reason.message : '来源访问失败，请换源后重试。');
    } finally {
      if (generation.current === n) setBusy('');
    }
  }
  useEffect(() => {
    generation.current++;
    setError('');
    setBusy('');
    setPlayback(undefined);
    setEpisodes(undefined);
    if (source && enabled) {
      if (mode === 'live') void run('live', { source: liveSource }, '正在加载直播频道…');
      else if (mode === 'vod' && !results)
        void (params.get('q')?.trim()
          ? run('search', { site, query }, '正在搜索点播…')
          : run('discover', { site: site || 'bttwoo', category }, '正在加载点播…'));
    }
    return () => {
      generation.current++;
    };
  }, [mode, source?.id, enabled]);
  function tab(value: string) {
    setParams(value === 'vod' ? {} : { tab: value });
  }
  function choose(form: ExtensionForm) {
    void run(form.id, form.values ?? {}, form.id === 'episodes' ? '正在读取剧集…' : '正在解析播放地址…');
  }
  const active = mode === 'live' ? live : (episodes ?? results);
  const items: PageItem[] = active?.sections?.flatMap((s) => s.items) ?? [];
  const liveForm = live?.tabs?.find((t) => t.id === 'live')?.forms[0];
  const liveSources = liveForm?.fields.find((f) => f.key === 'source')?.options ?? [];
  const groups = liveForm?.fields.find((f) => f.key === 'group')?.options ?? [];
  const choices = siteChoices(bootstrap.data);
  let ruleStatus: Array<{ id: string; name: string; type: string; reason?: string }> = [];
  let configErrors: Array<{ url: string; message: string }> = [];
  try {
    const status = JSON.parse(bootstrap.data?.outputs?.find((o) => o.title === '来源状态')?.text ?? '{}');
    ruleStatus = status.rules ?? [];
    configErrors = status.errors ?? [];
  } catch {}

  if (!enabled)
    return (
      <main className="tv-page">
        <h1>TV</h1>
        <p>此账号尚未启用影音，请联系管理员。</p>
      </main>
    );
  return (
    <main className="tv-page">
      <header className="tv-header">
        <h1>TV</h1>
        <Button
          disabled={!!busy}
          onClick={() => {
            if (mode === 'live') void run('live', { source: liveSource, group, query: channelQuery }, '正在刷新频道…');
            else void run('discover', { site: site || 'bttwoo', category }, '正在刷新点播…');
          }}
        >
          <Icon name="refresh" size={16} />
          刷新
        </Button>
      </header>
      <nav className="tv-tabs" aria-label="TV 功能">
        {[
          ['vod', '点播'],
          ['live', '直播'],
          ['sources', '来源'],
        ].map(([id, label]) => (
          <Button key={id} aria-current={mode === id ? 'page' : undefined} onClick={() => tab(id!)}>
            {label}
          </Button>
        ))}
      </nav>
      {sources.isPending || (bootstrap.isPending && source) ? <BusyIndicator busy label="正在加载 TV 来源…" /> : null}
      {sources.error || bootstrap.error ? <p role="alert">TV 来源加载失败，请刷新重试。</p> : null}
      {!sources.isPending && !source && (
        <p>
          还没有启用的 TV 来源。
          {admin && <Link to="/sources/manage/new?type=reader.tv%2Fvideo-tv&name=TV">添加 TV 来源</Link>}
        </p>
      )}
      {source && mode === 'vod' && (
        <form
          className="tv-toolbar"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            setPlayback(undefined);
            void run('search', { site, query }, '正在搜索点播…');
          }}
        >
          <label>
            点播来源
            <Select value={site} onChange={(e) => setSite(e.currentTarget.value)}>
              {(choices.length
                ? choices
                : [
                    { value: 'bttwoo', label: '比特' },
                    { value: 'wencai', label: '文采' },
                  ]
              ).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </label>
          <label className="tv-query field is-stacked">
            片名
            <input
              type="search"
              value={query}
              maxLength={200}
              placeholder="输入片名搜索"
              onChange={(e) => setQuery(e.currentTarget.value)}
            />
          </label>
          <Button type="submit" className="primary" disabled={!query.trim() || !!busy}>
            搜索
          </Button>
          <label>
            分类
            <Select
              value={category}
              onChange={(e) => {
                setCategory(e.currentTarget.value);
                setPlayback(undefined);
                void run('discover', { site: site || 'bttwoo', category: e.currentTarget.value }, '正在加载分类…');
              }}
            >
              <option value="1">电影</option>
              <option value="2">电视剧</option>
              <option value="animation">动漫</option>
            </Select>
          </label>
        </form>
      )}
      {source && mode === 'live' && (
        <form
          className="tv-toolbar"
          onSubmit={(e) => {
            e.preventDefault();
            void run('live', { source: liveSource, group, query: channelQuery }, '正在查找频道…');
          }}
        >
          <label>
            直播来源
            <Select
              value={liveSource}
              onChange={(e) => {
                setLiveSource(e.currentTarget.value);
                setGroup('');
                void run('live', { source: e.currentTarget.value }, '正在加载直播频道…');
              }}
            >
              {(liveSources.length ? liveSources : [{ value: 'xc-live', label: 'Yoursmile 直播' }]).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </label>
          <label>
            分组
            <Select
              value={group}
              onChange={(e) => {
                setGroup(e.currentTarget.value);
                void run(
                  'live',
                  { source: liveSource, group: e.currentTarget.value, query: channelQuery },
                  '正在筛选频道…',
                );
              }}
            >
              {(groups.length ? groups : [{ value: '', label: '全部分组' }]).map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Select>
          </label>
          <label className="tv-query field is-stacked">
            频道
            <input
              type="search"
              value={channelQuery}
              placeholder="搜索 CCTV、卫视或频道名"
              maxLength={120}
              onChange={(e) => setChannelQuery(e.currentTarget.value)}
            />
          </label>
          <Button type="submit" disabled={!!busy}>
            搜索频道
          </Button>
        </form>
      )}
      {mode === 'sources' && (
        <section className="tv-source-settings">
          <h2>TVBox 配置</h2>
          <p>配置提供点播规则和直播列表。来源访问失败会单独提示，不会当成“没有结果”。</p>
          {admin ? (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!source) return;
                setBusy('正在导入配置…');
                setError('');
                try {
                  const addresses = [
                    ...new Set(configText.replace(/\\(?=[:./])/g, '').match(/https?:\/\/[^\s<>"'\]\)]+/g) ?? []),
                  ];
                  const skipped = addresses.filter((address) => /\.md5(?:[?#]|$)/i.test(address)).length;
                  const configUrls = addresses.filter((address) => !/\.md5(?:[?#]|$)/i.test(address));
                  if (configText.trim() && !configUrls.length)
                    throw new Error('没有可导入的配置地址；MD5 校验地址不能作为配置。');
                  await api.saveSource(source.id, {
                    config: {
                      ...source.config,
                      configUrls,
                    },
                  });
                  const refreshed = await bootstrap.refetch();
                  if (refreshed.error) throw refreshed.error;
                  setConfigNotice(
                    '已保存配置，来源列表已刷新。' + (skipped ? `已跳过 ${skipped} 个 MD5 校验地址。` : ''),
                  );
                } catch (reason) {
                  setError(reason instanceof Error ? reason.message : '配置导入失败');
                } finally {
                  setBusy('');
                }
              }}
            >
              <label className="field is-stacked">
                配置地址，每行一个
                <textarea
                  rows={6}
                  value={configText}
                  placeholder="TVBox JSON 配置地址"
                  onChange={(e) => setConfigText(e.currentTarget.value)}
                />
              </label>
              <Button type="submit" disabled={!!busy}>
                保存并导入
              </Button>
              <Link to={'/sources/manage/' + source?.id}>直播列表设置</Link>
            </form>
          ) : (
            <p>由管理员统一维护配置，你可以在点播、直播中选择来源。</p>
          )}
          {configNotice && <p role="status">{configNotice}</p>}
          {bootstrap.data?.notice && <p role="status">{bootstrap.data.notice}</p>}
          {configErrors.map((item) => (
            <p role="alert" key={item.url}>
              {item.url}：{item.message}
            </p>
          ))}
          {ruleStatus.length > 0 && (
            <details>
              <summary>查看 {ruleStatus.length} 个来源的适配状态</summary>
              <ul className="tv-rule-status">
                {ruleStatus.map((rule) => (
                  <li key={rule.id}>
                    <strong>{rule.name}</strong>
                    <span>{rule.type === 'unsupported' ? rule.reason : '已适配，实际可用性以搜索结果为准'}</span>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </section>
      )}
      {busy && <BusyIndicator busy label={busy} />}
      {error && (
        <p className="tv-error" role="alert">
          {error}
        </p>
      )}
      {playback && mode !== 'sources' && (
        <SourcePlaybackPlayer key={playback.path} playback={playback} baseUrl={api.baseUrl} api={api} />
      )}
      {mode !== 'sources' && active && (
        <section className="tv-list-section" aria-label={mode === 'live' ? '直播频道' : '点播结果'}>
          <header>
            <h2>{episodes && mode === 'vod' ? episodes.title : (active.sections?.[0]?.title ?? '节目')}</h2>
            {episodes && mode === 'vod' && <Button onClick={() => setEpisodes(undefined)}>返回搜索结果</Button>}
          </header>
          {active.notice && (
            <p
              role={active.noticeKind === 'error' ? 'alert' : 'status'}
              className={active.noticeKind === 'error' ? 'tv-error' : undefined}
            >
              {active.notice}
            </p>
          )}
          {!busy && !items.length && !active.noticeKind && (
            <p>{active.sections?.[0]?.emptyText || '没有匹配结果，请换片名或来源。'}</p>
          )}
          <ul className={episodes && mode === 'vod' ? 'tv-episodes' : 'tv-results'}>
            {items.map((item, index) => {
              const form = item.forms?.find((f) => ['play', 'episodes', 'live-play'].includes(f.id));
              return (
                <li key={String(form?.values?.channel ?? form?.values?.ref ?? index)}>
                  <button
                    type="button"
                    disabled={!!busy || !form}
                    className="tv-result"
                    onClick={() => {
                      if (form) choose(form);
                    }}
                  >
                    <strong>{item.title}</strong>
                    {item.description && <small>{item.description}</small>}
                    <span>{form?.submit ?? ''}</span>
                  </button>
                </li>
              );
            })}
          </ul>
          <div className="tv-pagination">
            {active.forms
              .filter((f) => f.submit === '下一页' || f.submit === '上一页')
              .map((f) => (
                <Button key={f.submit} disabled={!!busy} onClick={() => choose(f)}>
                  {f.title || f.submit}
                </Button>
              ))}
          </div>
        </section>
      )}
    </main>
  );
}
