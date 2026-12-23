import { t } from '../../shared/i18n/index.ts';
import { safeHttpUrl } from './source-search-bridge.ts';
import type { ExtensionPage } from '../../api/sources.ts';

type Playback = NonNullable<ExtensionPage['playback']>;

export function devicePlaybackUrl(
  playback: Playback,
  baseUrl: string,
  endpoint = import.meta.env.VITE_TV_DEVICE_PLAYER_URL,
): string {
  const source = safeHttpUrl(playback.url, 8192);
  const target = source ? playerEndpoint(source, baseUrl, endpoint) : '';
  if (!source || !target) return '';
  const destination = new URL(target);
  if (source.startsWith('http:') && destination.protocol !== 'http:') return '';
  const values = new URLSearchParams({
    url: source,
    title: playback.title.slice(0, 300),
    kind: playback.kind,
    mode: playback.mode ?? 'vod',
  });
  if (/^\/api\/v1\/sources\/playback\/[\w-]{24}\/[\w-]{24}$/.test(playback.path)) {
    values.set('info', baseUrl.replace(/\/$/, '') + playback.path + '/info');
  }
  destination.hash = values.toString();
  return destination.href;
}

export function playerEndpoint(
  source: string,
  baseUrl: string,
  endpoint = import.meta.env.VITE_TV_DEVICE_PLAYER_URL,
): string {
  // Known HTTPS->HTTP 302 redirectors (e.g. mursor Huya) would hit mixed-content on HTTPS;
  // route them straight to the HTTP player when configured.
  const prefersHttpPlayer = source.startsWith('http:') || /^https:\/\/mursor\.ottiptv\.cc\/huya\//i.test(source);
  if (prefersHttpPlayer) {
    const target = safeHttpUrl(endpoint, 8192);
    if (target && new URL(target).protocol === 'http:') return target;
    if (source.startsWith('http:')) return '';
  }
  const base = safeHttpUrl(baseUrl, 8192);
  return base ? base.replace(/\/$/, '') + '/device-player.html' : '';
}

export function libraryPlaybackUrl(
  baseUrl: string,
  grant: string,
  part: string,
  source = 'https:',
  back = window.location.href,
): string {
  const endpoint = playerEndpoint(source, baseUrl);
  if (!endpoint) throw new Error(t('customSources.playback.httpPlayerRequired'));
  const url = new URL(endpoint);
  url.hash = new URLSearchParams({ library: baseUrl, grant, part, back: safeHttpUrl(back, 8192) ?? '' }).toString();
  return url.href;
}

export function navigateToVideo(url: string) {
  window.location.assign(url);
}

export function readDevicePlayback(hash: string): Playback & { info?: string; workspace?: string } {
  if (hash.length > 32_768) throw new Error(t('customSources.playback.addressTooLong'));
  const values = new URLSearchParams(hash.replace(/^#/, ''));
  const url = safeHttpUrl(values.get('url'), 8192);
  const kind = values.get('kind');
  if (!url || !['hls', 'file', 'audio'].includes(kind ?? ''))
    throw new Error(t('customSources.playback.invalidAddress'));
  const candidate = safeHttpUrl(values.get('info'), 8192);
  const info =
    candidate && /^\/.*api\/v1\/sources\/playback\/[\w-]{24}\/[\w-]{24}\/info$/.test(new URL(candidate).pathname)
      ? candidate
      : undefined;
  return {
    url,
    kind: kind as Playback['kind'],
    title: values.get('title')?.slice(0, 300) || t('customSources.playback.directDevice'),
    path: '/device-playback',
    mode: values.get('mode') === 'live' ? 'live' : 'vod',
    ...(info ? { info, workspace: info.replace(/\/info$/, '/workspace') } : {}),
  };
}
