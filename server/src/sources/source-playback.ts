import { randomBytes, createHash } from 'node:crypto';
import { isIP } from 'node:net';
import { badRequest, notFound } from '../lib/errors.ts';
import { publicHttpUrl, openPublicHttp } from './public-http.ts';
import type { ExtensionPage, ExtensionForm } from './extensions.ts';

export interface PlaybackContext {
  pageId: string;
  tv: boolean;
  page: ExtensionPage;
  action: string;
  values: Record<string, unknown>;
}
const videoActions = new Set(['live', 'live-play', 'live-pref', 'episodes', 'play', 'search', 'discover', 'search-page']);
const playbackLivePrefOps = new Set(['favorite', 'prefer', 'demote', 'undemote']);
export function playbackPage(page: ExtensionPage, tv = false) {
  const forms = (list?: ExtensionForm[]) =>
    list?.filter(
      (form) =>
        videoActions.has(form.id) &&
        !form.confirm &&
        !form.fields.some((field) => ['password', 'file'].includes(field.type)),
    );
  const content = (value: ExtensionPage | NonNullable<ExtensionPage['tabs']>[number]) => ({
    forms: forms(value.forms),
    sections: value.sections?.map((section) => ({
      ...section,
      items: section.items.map((item) => ({
        title: item.title,
        description: item.description,
        forms: forms(item.forms),
      })),
    })),
  });
  const safeOutputs = page.outputs?.filter((entry) => entry.title === '直播偏好');
  return {
    title: page.title,
    notice: page.notice,
    noticeKind: page.noticeKind,
    activeTab: page.activeTab,
    ...content(page),
    ...(safeOutputs?.length ? { outputs: safeOutputs } : {}),
    tabs: (tv ? page.tabs : undefined)
      ?.filter((tab) => ['live', 'search', 'discover'].includes(tab.id))
      .map((tab) => ({ id: tab.id, title: tab.title, ...content(tab) })),
  };
}

export interface PlaybackRequest {
  title: string;
  url: string;
  headers?: Record<string, string>;
  /** Live lists may use extensionless HLS endpoints, public IPs and custom ports. */
  kind?: 'hls' | 'file';
}

interface Session {
  owner: { userId: string; sourceId: string; authVersion: number };
  expires: number;
  asset: string;
  url: string;
  request: PlaybackRequest;
  context?: PlaybackContext;
  queue?: { page: ExtensionPage; values: Record<string, unknown> };
  mode: 'live' | 'vod';
  generation: number;
}

const SESSION_LIMIT = 64;
const invalidMedia = () => badRequest('来源未提供可直接播放的音视频或 HLS 地址', 'SOURCE_PLAYBACK_URL');
const token = () => randomBytes(18).toString('base64url');

function publicUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalidMedia();
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    isIP(url.hostname.replace(/^\[|\]$/g, '')) ||
    !url.hostname.includes('.') ||
    url.href.length > 8192
  )
    throw invalidMedia();
  url.hash = '';
  return url;
}

export function playbackKind(url: URL): 'hls' | 'file' | 'audio' {
  if (/\.m3u8$/i.test(url.pathname)) return 'hls';
  if (/\.mp4$/i.test(url.pathname)) return 'file';
  if (/\.(?:mp3|m4a|aac|ogg|oga|wav|flac)$/i.test(url.pathname)) return 'audio';
  throw invalidMedia();
}

export class SourcePlayback {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly open = openPublicHttp) {}

  create(owner: Session['owner'], request: PlaybackRequest, context?: PlaybackContext) {
    const url = request.kind ? publicHttpUrl(request.url) : publicUrl(request.url);
    const kind = request.kind ?? playbackKind(url);
    const id = token();
    const asset = token();
    for (const [old, entry] of this.sessions) if (entry.expires <= Date.now()) this.sessions.delete(old);
    if (this.sessions.size >= SESSION_LIMIT) this.sessions.delete(this.sessions.keys().next().value!);
    this.sessions.set(id, {
      owner,
      expires: Date.now() + 4 * 3600_000,
      asset,
      url: url.href,
      request: { ...request, url: url.href },
      ...(context ? { context } : {}),
      ...(context ? { queue: { page: context.page, values: context.values } } : {}),
      mode: context?.action === 'live-play' ? 'live' : 'vod',
      generation: 0,
    });
    return {
      title: request.title,
      kind,
      url: url.href,
      path: `/api/v1/sources/playback/${id}/${asset}`,
      mode: context?.action === 'live-play' ? ('live' as const) : ('vod' as const),
    };
  }

  workspace(id: string, asset: string, mayPlay: (owner: Session['owner']) => boolean) {
    this.redirect(id, asset, mayPlay);
    const session = this.sessions.get(id)!;
    const { context } = session;
    return {
      playback: {
        title: session.request.title,
        url: session.url,
        kind: session.request.kind ?? playbackKind(new URL(session.url)),
        mode: session.mode,
        path: `/api/v1/sources/playback/${id}/${asset}`,
      },
      page: context ? playbackPage(context.page, context.tv) : { title: session.request.title },
      tv: context?.tv ?? false,
      values: context?.tv ? context.values : {},
      scope: createHash('sha256')
        .update(session.owner.userId + '\0' + session.owner.sourceId)
        .digest('hex')
        .slice(0, 24),
      ...(session.queue
        ? {
            queue: {
              page: playbackPage(session.queue.page, context?.tv),
              values: context?.tv ? session.queue.values : {},
            },
          }
        : {}),
    };
  }

  prefetchAction(
    id: string,
    asset: string,
    mayPlay: (owner: Session['owner']) => boolean,
    action: string,
  ) {
    this.redirect(id, asset, mayPlay);
    const session = this.sessions.get(id)!;
    if (!session.context?.tv || action !== 'live')
      throw badRequest('此播放授权不支持该预加载操作', 'SOURCE_PLAYBACK_SCOPE');
    return { owner: session.owner, context: session.context };
  }

  action(
    id: string,
    asset: string,
    mayPlay: (owner: Session['owner']) => boolean,
    action: string,
    values: Record<string, unknown>,
  ) {
    this.redirect(id, asset, mayPlay);
    const session = this.sessions.get(id)!;
    if (!session.context || !videoActions.has(action))
      throw badRequest('此播放授权不支持该操作', 'SOURCE_PLAYBACK_SCOPE');
    if (action === 'live-pref' && !playbackLivePrefOps.has(String(values.op ?? '')))
      throw badRequest('此播放授权不支持该管理操作', 'SOURCE_PLAYBACK_SCOPE');
    if (!session.context.tv) {
      const page = playbackPage(session.context.page);
      const forms = [
        ...(page.forms ?? []),
        ...(page.sections ?? []).flatMap((section) => section.items.flatMap((item) => item.forms ?? [])),
      ];
      if (!forms.some((form) => form.id === action && JSON.stringify(form.values ?? {}) === JSON.stringify(values)))
        throw badRequest('操作不在当前播放列表内', 'SOURCE_PLAYBACK_SCOPE');
    }
    return { owner: session.owner, context: session.context, generation: ++session.generation };
  }

  update(
    id: string,
    asset: string,
    mayPlay: (owner: Session['owner']) => boolean,
    page: ExtensionPage,
    action: string,
    values: Record<string, unknown>,
    generation: number,
  ) {
    this.redirect(id, asset, mayPlay);
    const session = this.sessions.get(id)!;
    if (session.generation !== generation) throw badRequest('已有更新的播放操作，请重试', 'SOURCE_PLAYBACK_SUPERSEDED');
    session.context = { ...session.context!, page, action, values };
    if (page.playback) {
      const url = page.playback.kind ? publicHttpUrl(page.playback.url) : publicUrl(page.playback.url);
      if (!page.playback.kind) playbackKind(url);
      session.request = { ...page.playback, url: url.href };
      session.url = url.href;
      session.mode = action === 'live-play' ? 'live' : 'vod';
      session.queue = { page, values };
    }
    return this.workspace(id, asset, mayPlay);
  }

  // Cached clients still use tickets; redirect them without fetching any media on the server.
  redirect(id: string, asset: string, mayPlay: (owner: Session['owner']) => boolean): string {
    const session = this.sessions.get(id);
    if (!session || session.asset !== asset || session.expires <= Date.now() || !mayPlay(session.owner))
      throw notFound('播放链接已失效，请重新选集', 'SOURCE_PLAYBACK_EXPIRED');
    return session.url;
  }

  async info(id: string, asset: string, mayPlay: (owner: Session['owner']) => boolean, signal: AbortSignal) {
    const original = this.redirect(id, asset, mayPlay);
    const session = this.sessions.get(id)!;
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(session.request.headers ?? {})) {
      if (!['user-agent', 'referer', 'origin'].includes(key.toLowerCase())) continue;
      if (value.length > 2048 || /[\r\n\0]/.test(value)) throw badRequest('无效的来源请求头');
      if (key.toLowerCase() !== 'user-agent') publicHttpUrl(value);
      headers[key] = value;
    }
    // HEAD follows source redirects, but never reads or forwards a media body.
    const { response, url } = await this.open(publicHttpUrl(original), headers, signal, undefined, { method: 'HEAD' });
    response.destroy();
    return { url: response.statusCode === 200 || response.statusCode === 206 ? url.href : original };
  }
}
