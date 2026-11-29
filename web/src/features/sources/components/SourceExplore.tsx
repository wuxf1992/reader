import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import type { SourceEntry, SourceInstance, SourcePage } from '../../../api/sources.ts';
import type { LibraryScanResult } from '../../../api/types.ts';
import { useRuntime } from '../../../app/providers/runtime-context.tsx';
import { useAuthStore } from '../../../shared/stores/auth.store.ts';
import { useSettingsStore } from '../../../shared/stores/settings.store.ts';
import { LazyCover } from '../../../ui/lazy-cover.tsx';
import { notify } from '../../../ui/notifications.ts';
import { SearchableSelect } from '../../../ui/searchable-select.tsx';
import { Button, Callout, Icon } from '../../../ui/toolkit.tsx';
import { SourceBookDetails } from './SourceBookDetails.tsx';
import { Sheet } from '../../../ui/sheet.tsx';
import { BookMetadataSheet } from '../../../ui/book-metadata-sheet.tsx';
import { ChangeCoverSheet, type CoverBook } from '../../../ui/change-cover-sheet.tsx';
import { safeHttpUrl } from '../source-search-bridge.ts';

/** What a scan found, in the words of ui.md §4: what changed, or that nothing did. */
export function describeScan(result: LibraryScanResult): string {
  const parts = [
    result.added && `新增 ${result.added} 本`,
    result.updated && `更新 ${result.updated} 本`,
    result.removed && `${result.removed} 本文件已不在`,
  ].filter(Boolean);
  const failed = result.failed ? `${parts.length ? '；' : ''}${result.failed} 个文件读取失败` : '';
  return parts.length || failed ? `书库已更新：${parts.join('、')}${failed}` : '书库已是最新';
}

/** One step of the trail: the page a crumb leads back to. */
interface Crumb {
  ref?: string;
  title: string;
}

const coverUrl = (sourceId: string, entry: SourceEntry) =>
  entry.coverRef
    ? `/api/v1/sources/${encodeURIComponent(sourceId)}/cover?entryRef=${encodeURIComponent(entry.ref)}&coverRef=${encodeURIComponent(entry.coverRef)}`
    : null;

/**
 * 发现: walk what a source offers without a keyword.
 *
 * A page is one level: the levels below it (groups, sources, categories) are chips,
 * and the books on it are a list that grows with 加载更多. The trail of levels is a
 * breadcrumb, so going back is a tap on where you were rather than a button a
 * source has to supply.
 */
export function SourceExplore({ sources }: { sources: SourceInstance[] }) {
  const runtime = useRuntime(),
    navigate = useNavigate(),
    queryClient = useQueryClient();
  // The source is part of the address (?source=), so 书库 links land on the local library
  // and a reload stays where it was.
  const [params, setParams] = useSearchParams();
  const sourceId = params.get('source') ?? '';
  const setSourceId = (id: string) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        next.set('source', id);
        return next;
      },
      { replace: true },
    );
  // `local` names the built-in library whatever id an old database gave it.
  const selected =
    sources.find((source) => source.id === sourceId) ??
    (sourceId === 'local' ? sources.find((source) => source.pluginId === 'reader.local') : undefined) ??
    sources.find((source) => source.isDefault) ??
    sources[0];
  const selectedId = selected?.id ?? '';
  const layout = useSettingsStore((state) => state.settings.exploreLayout);
  // The local library is the one source a reader can add files to from here.
  const local = selected?.pluginId === 'reader.local';
  const admin = useAuthStore((state) => state.verifiedUser?.role === 'admin');
  const uploadAccess = useQuery({
    queryKey: ['library-upload', runtime.api.baseUrl],
    queryFn: ({ signal }) => runtime.api.uploadProbe({ signal }),
    enabled: local,
  });
  const [uploading, setUploading] = useState(false);
  const [trail, setTrail] = useState<Crumb[]>([]);
  const [page, setPage] = useState<SourcePage>();
  const [busy, setBusy] = useState(false);
  const [more, setMore] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const [detail, setDetail] = useState<SourceEntry | null>(null);
  const [acquired, setAcquired] = useState<Record<string, string>>({});
  const epoch = useRef(0);
  const open = async (crumbs: Crumb[], ref?: string) => {
    if (!selectedId) return;
    const run = ++epoch.current;
    setBusy(true);
    setError('');
    setFilter('');
    try {
      const next = await runtime.api.sourceCatalog(selectedId, ref ? { ref } : {});
      if (epoch.current !== run) return;
      setPage(next);
      setTrail([...crumbs, { ...(ref ? { ref } : {}), title: next.title || (crumbs.length ? '…' : '浏览') }]);
    } catch (reason) {
      if (epoch.current === run) setError(reason instanceof Error ? reason.message : '加载失败，请重试');
    } finally {
      if (epoch.current === run) setBusy(false);
    }
  };
  const current = trail.at(-1);
  const website = safeHttpUrl(page?.originUrl);
  const upload = async (files: File[]) => {
    setUploading(true);
    setError('');
    try {
      const result = await runtime.api.upload(files, current?.ref ?? '', 'rename');
      notify(
        result.uploaded.length
          ? `已上传 ${result.uploaded.length} 个文件到书库${result.skipped.length ? `；${result.skipped.length} 个已跳过` : ''}`
          : '没有文件被上传：' + (result.skipped[0]?.reason ?? '格式不受支持'),
        { kind: result.uploaded.length ? 'success' : 'error' },
      );
      for (const key of ['shelf', 'search', 'library-files']) void queryClient.invalidateQueries({ queryKey: [key] });
      await open(trail.slice(0, -1), current?.ref);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '上传失败，请重试');
    } finally {
      setUploading(false);
    }
  };
  // 刷新: look at the library again and reload the level being shown. An administrator's
  // refresh scans first, so a file just copied into the books folder turns up here.
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    const run = epoch.current;
    setRefreshing(true);
    setError('');
    try {
      const result = await runtime.api.refreshLibrary(admin);
      for (const key of ['shelf', 'search', 'library-files']) void queryClient.invalidateQueries({ queryKey: [key] });
      if (epoch.current === run) await open(trail.slice(0, -1), current?.ref);
      if (result) notify(describeScan(result), { kind: result.failed ? 'error' : 'success' });
    } catch (reason) {
      if (epoch.current === run) setError(reason instanceof Error ? reason.message : '刷新失败，请重试');
    } finally {
      setRefreshing(false);
    }
  };
  // An administrator edits 书库's books and gives them another cover from here, on the
  // shelf or not: what is changed is the library's, shown to every reader.
  const [editing, setEditing] = useState<string | null>(null);
  const [covering, setCovering] = useState<CoverBook | null>(null);
  const changeCover = async (bookId: string) => {
    const run = epoch.current;
    try {
      // The sheet offers 恢复文件封面 only to a book whose cover was set by hand.
      const { book } = await runtime.api.getBook(bookId);
      if (epoch.current !== run) return;
      setDetail(null);
      setCovering({ id: book.id, title: book.title, format: book.format, manualFields: book.manualFields });
    } catch (reason) {
      notify(reason instanceof Error ? reason.message : '读取书籍失败', { kind: 'error' });
    }
  };
  const changed = () => {
    for (const key of ['shelf', 'search', 'library-files', 'source-detail'])
      void queryClient.invalidateQueries({ queryKey: [key] });
    void open(trail.slice(0, -1), current?.ref);
  };
  const loadMore = async () => {
    if (!page?.nextCursor || more || !selectedId) return;
    const run = epoch.current;
    setMore(true);
    setError('');
    try {
      const next = await runtime.api.sourceCatalog(selectedId, {
        ...(current?.ref ? { ref: current.ref } : {}),
        cursor: page.nextCursor,
      });
      if (epoch.current !== run) return;
      const seen = new Set(page.items.map((entry) => entry.ref));
      const navigationRefs = new Set(page.navigation?.map((entry) => entry.ref));
      const { nextCursor: _previous, ...rest } = page,
        cursor = next.items.length || next.navigation?.length ? next.nextCursor : undefined;
      setPage({
        ...rest,
        items: [...page.items, ...next.items.filter((entry) => !seen.has(entry.ref))],
        ...((page.navigation || next.navigation) && {
          navigation: [
            ...(page.navigation ?? []),
            ...(next.navigation ?? []).filter((entry) => !navigationRefs.has(entry.ref)),
          ],
        }),
        ...(cursor ? { nextCursor: cursor } : {}),
      });
    } catch (reason) {
      if (epoch.current === run) setError(reason instanceof Error ? reason.message : '加载失败，请重试');
    } finally {
      setMore(false);
    }
  };
  useEffect(() => {
    ++epoch.current;
    setPage(undefined);
    setTrail([]);
    setError('');
    setDetail(null);
    setEditing(null);
    setCovering(null);
    setAcquired({});
    if (selectedId) void open([]);
    return () => {
      ++epoch.current;
    };
  }, [selectedId]);
  const detailQuery = useQuery({
    queryKey: ['source-detail', runtime.api.baseUrl, selectedId, detail?.ref],
    queryFn: () => runtime.api.sourceDetail(selectedId, detail!.ref),
    enabled: !!detail,
  });
  useEffect(() => {
    if (detail && detailQuery.data) setDetail({ ...detail, ...detailQuery.data });
  }, [detailQuery.data]);
  const acquire = useMutation({
    mutationFn: ({ ref, option }: { ref: string; option?: string }) =>
      runtime.api.acquireSource(selectedId, ref, option),
    onError: (reason) => notify(reason instanceof Error ? reason.message : '加入书架失败', { kind: 'error' }),
  });
  const acquireEntry = (entry: SourceEntry, option?: string) =>
    acquire.mutate(option === undefined ? { ref: entry.ref } : { ref: entry.ref, option }, {
      onSuccess: (result) => {
        if (result.kind === 'action-required') notify(result.action?.label ?? '请先完成授权', { kind: 'error' });
        else if (result.publicationId) {
          setAcquired((previous) => ({ ...previous, [entry.ref]: result.publicationId! }));
          notify(`已加入书架：《${entry.title}》`, { kind: 'success' });
          void queryClient.invalidateQueries({ queryKey: ['shelf'] });
        }
      },
    });
  if (!sources.length)
    return (
      <section className="sources-card">
        <p className="muted">暂无可浏览的来源。添加并启用支持分类浏览的来源后，可在这里选择分类和榜单。</p>
      </section>
    );
  const links = page?.navigation ?? [],
    shown = links.filter((link) => link.title.toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()));
  const canUpload = local && uploadAccess.data?.allowed === true && uploadAccess.data.writable;
  // What a book offers: read it if it is (or has just become) a shelf book, else add it.
  const action = (entry: SourceEntry, quiet = false) => {
    const option = entry.options?.[0],
      bookId = acquired[entry.ref] ?? entry.metadata?.publicationId;
    return bookId ? (
      <Button className={quiet ? '' : 'primary'} onClick={() => navigate(`/book/${encodeURIComponent(bookId)}`)}>
        阅读
      </Button>
    ) : (
      <Button
        className={quiet ? '' : 'primary'}
        disabled={option?.available === false || acquire.isPending}
        onClick={() => acquireEntry(entry, option?.id)}
      >
        {option?.label ?? '加入书架'}
      </Button>
    );
  };
  return (
    <>
      <section className="sources-card explore" aria-busy={busy}>
        {/* One bar: which source, what the local library adds, and how the books are laid out. */}
        <div className="explore-tools">
          <SearchableSelect
            label="选择来源"
            value={selectedId}
            options={sources.map((source) => ({
              value: source.id,
              label: source.name + (source.isDefault ? '（默认）' : ''),
            }))}
            onChange={setSourceId}
          />
          {website && (
            <a className="button" href={website} target="_blank" rel="noopener noreferrer">
              <Icon name="external" size={18} />
              <span>打开网站</span>
            </a>
          )}
          {canUpload && (
            <label className={'button' + (uploading || busy ? ' is-disabled' : '')}>
              <Icon name="upload" size={18} />
              <span>{uploading ? '上传中…' : '上传书籍'}</span>
              <input
                hidden
                type="file"
                multiple
                disabled={uploading || busy}
                onChange={(event) => {
                  const files = Array.from(event.currentTarget.files ?? []);
                  if (files.length) void upload(files);
                  event.currentTarget.value = '';
                }}
              />
            </label>
          )}
          {local && (
            <button
              type="button"
              className="button"
              disabled={refreshing || busy || uploading}
              aria-label={admin ? '扫描书库并刷新' : '刷新书库'}
              title={admin ? '扫描书库并刷新' : '刷新书库'}
              onClick={() => void refresh()}
            >
              <Icon name="refresh" size={18} />
              <span>{refreshing ? (admin ? '扫描中…' : '刷新中…') : '刷新'}</span>
            </button>
          )}
          {local && admin && (
            <Link
              className="button"
              to={current?.ref ? `/library/files?path=${encodeURIComponent(current.ref)}` : '/library/files'}
            >
              <Icon name="folder" size={18} />
              <span>文件管理</span>
            </Link>
          )}
          <div className="segmented explore-layout" role="group" aria-label="布局">
            {(
              [
                ['list', '列表'],
                ['grid', '网格'],
              ] as const
            ).map(([value, label]) => (
              <button
                type="button"
                key={value}
                aria-pressed={layout === value}
                onClick={() => {
                  void runtime.updateSettings({ exploreLayout: value });
                }}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <nav className="explore-trail" aria-label="当前位置">
          {trail.map((crumb, index) =>
            index === trail.length - 1 ? (
              <strong key={index} aria-current="page">
                {crumb.title}
              </strong>
            ) : (
              <span key={index}>
                <button type="button" disabled={busy} onClick={() => void open(trail.slice(0, index), crumb.ref)}>
                  {crumb.title}
                </button>
                <Icon name="chevron-right" size={14} />
              </span>
            ),
          )}
          {!trail.length && <strong>浏览</strong>}
        </nav>
        {error && (
          <Callout tone="error" onDismiss={() => setError('')}>
            {error}
          </Callout>
        )}
        {busy && !page && (
          <p className="muted" role="status">
            正在加载…
          </p>
        )}
        {links.length > 16 && (
          <input
            className="explore-filter"
            type="search"
            aria-label="筛选"
            placeholder={`在 ${links.length} 项中筛选`}
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
          />
        )}
        {links.length > 0 && (
          <div className="explore-links">
            {shown.map((link) => (
              <button
                type="button"
                className="explore-link"
                key={link.ref}
                disabled={busy}
                onClick={() => void open(trail, link.ref)}
              >
                {link.title}
              </button>
            ))}
            {!shown.length && <p className="muted">没有匹配的项</p>}
          </div>
        )}
        {page &&
          page.items.length > 0 &&
          (layout === 'grid' ? (
            <div className="explore-grid">
              {page.items.map((entry) => (
                <article className="explore-card" key={entry.ref}>
                  <button
                    type="button"
                    className="explore-card-open"
                    aria-label={`${entry.title} 详情`}
                    onClick={() => setDetail(entry)}
                  >
                    <LazyCover url={coverUrl(selectedId, entry)} title={entry.title} />
                    <strong>{entry.title}</strong>
                    <small>{entry.authors?.join(' / ') || '作者未知'}</small>
                  </button>
                  {action(entry, true)}
                </article>
              ))}
            </div>
          ) : (
            <div className="explore-books">
              {page.items.map((entry) => (
                <article className="explore-book" key={entry.ref}>
                  <LazyCover url={coverUrl(selectedId, entry)} title={entry.title} />
                  <div className="explore-book-text">
                    <strong>{entry.title}</strong>
                    <small>
                      {entry.authors?.join(' / ') || '作者未知'}
                      {entry.latestChapter ? ` · ${entry.latestChapter}` : ''}
                    </small>
                    {entry.description && <p>{entry.description}</p>}
                  </div>
                  <div className="explore-book-actions">
                    <Button onClick={() => setDetail(entry)}>详情</Button>
                    {action(entry)}
                  </div>
                </article>
              ))}
            </div>
          ))}
        {page && !busy && !links.length && !page.items.length && (
          <div className="catalog-empty">
            <strong>{local ? '这个文件夹里还没有书' : '这里还没有内容'}</strong>
            <p>
              {local
                ? canUpload
                  ? '用上方的“上传书籍”添加，或把文件放进书库目录后等待扫描。'
                  : '把文件放进书库目录后，扫描完成就会出现在这里。'
                : '换一个分类或书源试试。'}
            </p>
          </div>
        )}
        {page?.nextCursor && (
          <div className="catalog-pagination">
            <button className="button" type="button" disabled={more || busy} onClick={() => void loadMore()}>
              {more ? '正在加载…' : '加载更多'}
            </button>
          </div>
        )}
      </section>
      {detail && (
        <Sheet title={detail.title || '书籍详情'} onClose={() => setDetail(null)}>
          <div className="sheet-form">
            {detailQuery.isPending && <p>正在读取书籍详情…</p>}
            {detailQuery.error && <Callout tone="error">{detailQuery.error.message}</Callout>}
            <SourceBookDetails
              key={selectedId + ':' + detail.ref}
              entry={detail}
              sourceId={selectedId}
              sourceName={selected?.name}
              inShelf={!!(acquired[detail.ref] || detail.shelfBookId || detail.metadata?.publicationId)}
              canPreview={!!selected?.descriptor?.capabilities.includes('acquire.chapters') && !detailQuery.isFetching}
              onChapterCount={(ref, count) =>
                setDetail((previous) =>
                  previous?.ref === ref
                    ? { ...previous, metadata: { ...previous.metadata, chapterCount: count } }
                    : previous,
                )
              }
            />
            {(detail.options?.length ? detail.options : [{ id: '', label: '加入书架' }]).map((option) => (
              <Button
                key={option.id}
                disabled={
                  !!(acquired[detail.ref] || detail.shelfBookId || detail.metadata?.publicationId) ||
                  option.available === false
                }
                busy={acquire.isPending}
                onClick={() => acquireEntry(detail, option.id)}
              >
                {acquired[detail.ref] || detail.shelfBookId || detail.metadata?.publicationId
                  ? '已加入书架'
                  : option.label}
              </Button>
            ))}
            {local && admin && (
              <div className="book-detail-manage">
                <Button
                  onClick={() => {
                    setEditing(detail.ref);
                    setDetail(null);
                  }}
                >
                  编辑信息
                </Button>
                <Button onClick={() => void changeCover(detail.ref)}>更换封面</Button>
              </div>
            )}
          </div>
        </Sheet>
      )}
      {editing && <BookMetadataSheet bookId={editing} onClose={() => setEditing(null)} onSaved={changed} />}
      {covering && <ChangeCoverSheet book={covering} onClose={() => setCovering(null)} onChanged={changed} />}
    </>
  );
}
