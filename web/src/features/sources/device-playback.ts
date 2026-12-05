import { safeHttpUrl } from './source-search-bridge.ts';
import type { ExtensionPage } from '../../api/sources.ts';

type Playback = NonNullable<ExtensionPage['playback']>;

export function devicePlaybackUrl(
  playback: Playback,
  baseUrl: string,
  endpoint = import.meta.env.VITE_TV_DEVICE_PLAYER_URL,
): string {
  const source = safeHttpUrl(playback.url, 8192);
  const target = safeHttpUrl(endpoint, 8192);
  if (!source || !target) return '';
  const destination = new URL(target);
  if (source.startsWith('http:') && destination.protocol !== 'http:') return '';
  const values = new URLSearchParams({ url: source, title: playback.title.slice(0, 300), kind: playback.kind });
  if (/^\/api\/v1\/sources\/playback\/[\w-]{24}\/[\w-]{24}$/.test(playback.path)) {
    values.set('info', baseUrl.replace(/\/$/, '') + playback.path + '/info');
  }
  destination.hash = values.toString();
  return destination.href;
}

export function readDevicePlayback(hash: string): Playback & { info?: string } {
  if (hash.length > 32_768) throw new Error('播放地址过长，请返回 Reader 重选频道。');
  const values = new URLSearchParams(hash.replace(/^#/, ''));
  const url = safeHttpUrl(values.get('url'), 8192);
  const kind = values.get('kind');
  if (!url || !['hls', 'file', 'audio'].includes(kind ?? '')) throw new Error('播放地址无效，请从 Reader 打开。');
  const candidate = safeHttpUrl(values.get('info'), 8192);
  const info =
    candidate && /^\/.*api\/v1\/sources\/playback\/[\w-]{24}\/[\w-]{24}\/info$/.test(new URL(candidate).pathname)
      ? candidate
      : undefined;
  return {
    url,
    kind: kind as Playback['kind'],
    title: values.get('title')?.slice(0, 300) || '设备直连播放',
    path: '/device-playback',
    ...(info ? { info } : {}),
  };
}
