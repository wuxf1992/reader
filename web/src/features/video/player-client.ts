import { findTvOutput } from './tv-output.ts';
import { t } from '../../shared/i18n/index.ts';
import { combineAbortSignals } from '../../core/abort.ts';
import type { ExtensionPage, ExtensionForm } from '../../api/sources.ts';
import type { Playback, Progress } from '../media/api/media-api.ts';
import { libraryPlaybackUrl, playerEndpoint, readDevicePlayback, takeReaderHandoff } from '../sources/device-playback.ts';
import { safeHttpUrl } from '../sources/source-search-bridge.ts';

export type Video = {
  title: string;
  url: string;
  kind: 'file' | 'hls';
  mode: 'live' | 'vod';
  key: string;
  position?: number;
  start?: number;
  end?: number | null;
};
export type Workspace = {
  playback: NonNullable<ExtensionPage['playback']>;
  page: ExtensionPage;
  tv: boolean;
  values: Record<string, unknown>;
  scope?: string;
  queue?: { page: ExtensionPage; values: Record<string, unknown> };
};
export type VideoItem = { id: string; title: string; description?: string; forms?: ExtensionForm[] };
export type Subtitle = { id: string; label: string; language: string };
export type CustomLiveSourceItem = {
  id: string;
  name: string;
  url: string;
};
export type LivePrefsPayload = {
  version?: string;
  source?: string;
  favorites: string[];
  demoted: string[];
  preferred: Record<string, string>;
  customSources?: CustomLiveSourceItem[];
};
export function parseLivePrefs(page?: ExtensionPage): LivePrefsPayload | undefined {
  const raw = findTvOutput(page, 'preferences')?.text;
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<LivePrefsPayload>;
    const customSources = Array.isArray(parsed.customSources)
      ? parsed.customSources.filter(
          (x): x is CustomLiveSourceItem =>
            Boolean(x) &&
            typeof x === 'object' &&
            typeof x.id === 'string' &&
            typeof x.name === 'string' &&
            typeof x.url === 'string',
        )
      : undefined;
    return {
      ...(typeof parsed.version === 'string' ? { version: parsed.version } : {}),
      ...(typeof parsed.source === 'string' ? { source: parsed.source } : {}),
      favorites: Array.isArray(parsed.favorites)
        ? parsed.favorites.filter((x): x is string => typeof x === 'string')
        : [],
      demoted: Array.isArray(parsed.demoted) ? parsed.demoted.filter((x): x is string => typeof x === 'string') : [],
      preferred: parsed.preferred && typeof parsed.preferred === 'object' ? parsed.preferred : {},
      ...(customSources ? { customSources } : {}),
    };
  } catch {
    return undefined;
  }
}
export async function playerJson<T>(
  url: string,
  body?: unknown,
  headers: Record<string, string> = {},
  method = body === undefined ? 'GET' : 'POST',
  signal?: AbortSignal,
  timeout = 25_000,
): Promise<T> {
  const combined = combineAbortSignals([...(signal ? [signal] : []), AbortSignal.timeout(timeout)]);
  try {
    const response = await fetch(url, {
      method,
      credentials: 'omit',
      keepalive: method === 'PUT',
      headers: { ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: combined.signal,
    });
    if (response.status === 204 && response.ok) return undefined as T;
    const value = (await response.json()) as T & { error?: { message?: string } };
    if (!response.ok) throw new Error(value.error?.message || t('customMedia.couldNotReadPlaybackDetailsReopenFrom'));
    return value;
  } finally {
    combined.dispose();
  }
}
export function workspaceItems(page: ExtensionPage): VideoItem[] {
  return (page.sections ?? [])
    .flatMap((section) => section.items)
    .filter((item) => item.forms?.some((f) => ['play', 'live-play', 'episodes'].includes(f.id)))
    .map((item) => ({
      title: item.title,
      ...(item.description ? { description: item.description } : {}),
      forms: item.forms ?? [],
      id: JSON.stringify(item.forms?.[0]?.values ?? item.title),
    }));
}
// The standalone player is outside React Router. Only pop a verified Reader entry.
export function returnToReader(client: SourcePlayerClient | LibraryPlayerClient, fallback: string) {
  const navigation = (
    window as Window & {
      navigation?: { currentEntry: { index: number } | null; entries(): { url: string | null }[] };
    }
  ).navigation;
  const previous = navigation?.entries()[(navigation.currentEntry?.index ?? 0) - 1]?.url;
  if (client.fromReader || previous?.startsWith(client.base + '/#/')) history.back();
  else location.replace(fallback);
}

export function buildPlayerHash(title: string, url: string, kind: 'hls' | 'file', mode: 'live' | 'vod'): string {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''));
  params.set('url', url);
  params.set('title', title.slice(0, 300));
  params.set('kind', kind);
  params.set('mode', mode);
  return '#' + params.toString();
}
export async function resolveHttpsFallback(
  client: SourcePlayerClient,
  video: Pick<Video, 'title' | 'url' | 'kind' | 'mode'>,
  signal: AbortSignal,
): Promise<{ handled: true; next?: { url: string; kind: 'hls' | 'file' } } | { handled: false }> {
  const playbackUrl = client.state?.playback?.url ?? client.initial?.url;
  const resolved =
    playbackUrl === video.url && typeof client.resolveInfo === 'function'
      ? await client.resolveInfo(signal)
      : undefined;
  if (signal.aborted) return { handled: true };
  if (resolved && resolved !== video.url) {
    const nextKind: 'hls' | 'file' = /\.mp4(?:[?#]|$)/i.test(resolved) ? 'file' : 'hls';
    const nextHash = buildPlayerHash(video.title, resolved, nextKind, video.mode);
    if (resolved.startsWith('http:')) {
      const target = playerEndpoint(resolved, client.base);
      if (target) {
        location.replace(target + nextHash);
        return { handled: true };
      }
      return { handled: false };
    }
    try {
      history.replaceState(null, '', nextHash);
    } catch {}
    return { handled: true, next: { url: resolved, kind: nextKind } };
  }
  const pathname = (() => {
    try {
      return new URL(video.url).pathname;
    } catch {
      return '';
    }
  })();
  if (!/\.(?:m3u8|mp4|flv|ts)$/i.test(pathname)) {
    const httpPlayer = playerEndpoint('http://compat.invalid/', client.base);
    if (httpPlayer) {
      location.replace(httpPlayer + buildPlayerHash(video.title, video.url, video.kind, video.mode));
      return { handled: true };
    }
  }
  return { handled: false };
}
export function videoFromWorkspace(state: Workspace): Video {
  const playback = state.playback;
  const url = safeHttpUrl(playback.url, 8192);
  if (!url || playback.kind === 'audio') throw new Error(t('customMedia.pageSupportsVideoPlaybackOnly'));
  return {
    title: playback.title,
    url,
    kind: playback.kind,
    mode: playback.mode ?? 'vod',
    key: `${state.scope ?? 'source'}:${playback.title}`,
  };
}
export class SourcePlayerClient {
  readonly fromReader: boolean;
  readonly initial;
  readonly base;
  state: Workspace | undefined;
  constructor(hash: string) {
    this.fromReader = takeReaderHandoff(hash);
    this.initial = readDevicePlayback(hash);
    this.base = this.initial.info?.replace(/\/api\/v1\/sources\/playback\/.*$/, '') ?? '';
  }
  initialVideo(): Video {
    return videoFromWorkspace({
      playback: this.initial,
      page: { title: this.initial.title, forms: [] },
      tv: this.initial.mode === 'live',
      values: {},
    });
  }
  async load(signal?: AbortSignal) {
    this.state = this.initial.workspace
      ? await playerJson<Workspace>(this.initial.workspace, undefined, {}, 'GET', signal)
      : { playback: this.initial, page: { title: this.initial.title, forms: [] }, tv: false, values: {} };
    return this.state!;
  }
  async action(form: Pick<ExtensionForm, 'id' | 'values'>, signal?: AbortSignal) {
    if (!this.initial.workspace) throw new Error(t('customMedia.playbackUrlHasNoChannelsEpisodes'));
    this.state = await playerJson<Workspace>(
      this.initial.workspace,
      { action: form.id, values: form.values ?? {} },
      {},
      'POST',
      signal,
    );
    return this.state!;
  }
  async prefetch(form: Pick<ExtensionForm, 'id' | 'values'>, signal?: AbortSignal) {
    if (!this.initial.workspace) return undefined;
    return playerJson<{ page: ExtensionPage }>(
      this.initial.workspace,
      { action: form.id, values: form.values ?? {}, prefetch: true },
      {},
      'POST',
      signal,
    );
  }
  async resolveInfo(signal?: AbortSignal): Promise<string | undefined> {
    if (!this.initial.info) return undefined;
    try {
      const info = await playerJson<{ url?: string }>(this.initial.info, undefined, {}, 'GET', signal, 5000);
      return safeHttpUrl(info?.url, 8192) ?? undefined;
    } catch {
      return undefined;
    }
  }
  async video(state: Workspace, _signal?: AbortSignal) {
    // Play directly from the resolved source URL; skip blocking 8s HEAD /info probe.
    return videoFromWorkspace(state);
  }
}
export class LibraryPlayerClient {
  readonly fromReader: boolean;
  readonly base: string;
  readonly grant: string;
  readonly selected: string;
  readonly back: string;
  session: Playback | undefined;
  private readonly sequences = new WeakMap<Playback, number>();
  private saves: Promise<void> = Promise.resolve();
  constructor(hash: string) {
    this.fromReader = takeReaderHandoff(hash);
    const params = new URLSearchParams(hash.slice(1));
    const base = safeHttpUrl(params.get('library'), 8192);
    const grant = params.get('grant') ?? '',
      selected = params.get('part') ?? '';
    if (!base || !/^[\w-]{43}$/.test(grant) || !/^[\w.-]{1,100}$/.test(selected))
      throw new Error(t('customMedia.playbackAccessInvalidReopenFromReader'));
    this.base = base.replace(/\/$/, '');
    this.grant = grant;
    this.selected = selected;
    const back = safeHttpUrl(params.get('back'), 8192);
    const backUrl = back ? new URL(back) : undefined;
    this.back =
      backUrl && backUrl.origin === new URL(base).origin && !/^#\/media\/video\/player(?:[/?]|$)/.test(backUrl.hash)
        ? back!
        : this.base + '/#/media/video';
  }
  request<T>(path: string, body?: unknown, method?: string, signal?: AbortSignal) {
    return playerJson<T>(
      this.base + '/api/v1/media/background/' + path,
      body,
      { 'x-media-background': this.grant },
      method,
      signal,
    );
  }
  playlist(offset = 0, signal?: AbortSignal, selected = '') {
    return this.request<{ items: VideoItem[]; total: number; offset: number; scope?: string }>(
      'playlist?offset=' + offset + (selected ? '&part=' + encodeURIComponent(selected) : ''),
      undefined,
      'GET',
      signal,
    );
  }
  async select(item: VideoItem, signal?: AbortSignal): Promise<Video> {
    await this.saves.catch(() => {});
    const session = await this.request<Playback>('playback', { partId: item.id }, 'POST', signal);
    const parsed = new URL(session.streamUrl, this.base);
    if (parsed.origin !== new URL(this.base).origin || !/^\/api\/v1\/media\/streams\//.test(parsed.pathname))
      throw new Error(t('customMedia.invalidMediaPlaybackUrl'));
    const result = await this.request<{ url: string; local: boolean }>(
      'playback/' + session.id + '/source',
      { ticket: parsed.searchParams.get('ticket') },
      'POST',
      signal,
    );
    const url = result.local ? this.base + result.url : safeHttpUrl(result.url, 8192);
    if (!url) throw new Error(t('customMedia.mediaLibraryProvidedNoDirectPlaybackUrl'));
    this.session = session;

    if (url.startsWith('http:') && window.location.protocol === 'https:') {
      window.location.replace(libraryPlaybackUrl(this.base, this.grant, item.id, url, this.back));
      throw new Error(t('customMedia.openingHttpCompatiblePlayer'));
    }
    return {
      title: item.title,
      url,
      kind: /mpegurl|mp2t|flv/i.test(session.contentType) || /\.m3u8(?:[?#]|$)/i.test(url) ? 'hls' : 'file',
      mode: 'vod',
      key: session.partId,
      position: session.position,
      start: session.start,
      end: session.end,
    };
  }
  save(position: number, completed = false) {
    const session = this.session;
    if (!session || !Number.isFinite(position)) return this.saves;
    this.saves = this.saves
      .catch(() => {})
      .then(async () => {
        this.sequences.set(session, (this.sequences.get(session) ?? 0) + 1);
        const value = await this.request<Progress>(
          'playback/' + session.id + '/progress',
          {
            sequence: this.sequences.get(session)!,
            revision: session.revision,
            position: Math.max(session.start, Math.min(position, session.end ?? Infinity)),
            completed,
          },
          'PUT',
        );
        session.revision = value.revision;
      });
    return this.saves;
  }
  async close() {
    await this.saves.catch(() => {});
    return playerJson<void>(
      this.base + '/api/v1/media/background-grants/current',
      undefined,
      { 'x-media-background': this.grant },
      'DELETE',
    );
  }
  async renew() {
    const session = this.session;
    if (session && session.expiresAt - Date.now() < 120_000) {
      const value = await this.request<{ expiresAt: number }>('playback/' + session.id + '/renew', {});
      session.expiresAt = value.expiresAt;
    }
  }
  subtitles(signal?: AbortSignal) {
    return this.session
      ? this.request<{ items: Subtitle[] }>('playback/' + this.session.id + '/subtitles', undefined, 'GET', signal)
      : Promise.resolve({ items: [] });
  }
  subtitle(id: string, signal?: AbortSignal) {
    return this.request<{ webvtt: string }>(
      'playback/' + this.session!.id + '/subtitles/' + encodeURIComponent(id),
      undefined,
      'GET',
      signal,
    );
  }
  /** Ticket-authenticated WebVTT URL for external cast receivers (never a blob URL). */
  subtitleCastUrl(id: string): string | undefined {
    const session = this.session;
    if (!session || !id) return undefined;
    try {
      const stream = new URL(session.streamUrl, this.base);
      const ticket = stream.searchParams.get('ticket');
      if (!ticket || !/^\/api\/v1\/media\/streams\//.test(stream.pathname)) return undefined;
      return `${this.base}${stream.pathname.replace(/\/$/, '')}/subtitles/${encodeURIComponent(id)}?ticket=${encodeURIComponent(ticket)}`;
    } catch {
      return undefined;
    }
  }
}
