import { t } from '../../shared/i18n/index.ts';
import type { Video, VideoItem } from './player-client.ts';

export type VideoFit = 'contain' | 'cover' | 'fill';
export type LineStatus = 'connecting' | 'playing' | 'error';
export type NoticeTone = 'neutral' | 'success' | 'error';
export type LineProbe =
  | { state: 'testing' }
  | { state: 'ok'; ms: number; at: number }
  | { state: 'dead'; status: number; at: number }
  | { state: 'cors'; at: number }
  | { state: 'timeout'; at: number }
  | { state: 'mixed'; at: number }
  | { state: 'skipped'; at: number };

export const FIT_KEY = 'reader.live.videoFit';
export const STATS_PIN_KEY = 'reader.live.alwaysShowStats';
export function lastLiveKey(base: string, scope: string): string {
  return 'reader.tv.player:' + JSON.stringify([base.replace(/\/$/, ''), scope]);
}
export const FIT_ORDER: VideoFit[] = ['contain', 'cover', 'fill'];
export const FIT_SHORT: Record<VideoFit, string> = {
  get contain() {
    return t('customMedia.fit');
  },
  get cover() {
    return t('customMedia.fill');
  },
  get fill() {
    return t('customMedia.stretch');
  },
};
export const FIT_FULL: Record<VideoFit, string> = {
  get contain() {
    return t('customMedia.fitImage');
  },
  get cover() {
    return t('customMedia.fillProportionally');
  },
  get fill() {
    return t('customMedia.stretchFullscreen');
  },
};

export function haptic() {
  try {
    navigator.vibrate?.(8);
  } catch {}
}

export function readFit(): VideoFit {
  try {
    const v = localStorage.getItem(FIT_KEY);
    if (v === 'contain' || v === 'cover' || v === 'fill') return v;
  } catch {}
  return 'contain';
}

export function readStatsPin(): boolean {
  try {
    return localStorage.getItem(STATS_PIN_KEY) === '1';
  } catch {
    return false;
  }
}

export function extractResolutionHint(url: string): string {
  if (!url) return '';
  if (/(?:^|[^0-9])(?:4k|2160p?)(?:[^0-9]|$)/i.test(url)) return '4K';
  if (/(?:^|[^0-9])1080p?(?:[^0-9]|$)/i.test(url)) return '1080p';
  if (/(?:^|[^0-9])720p?(?:[^0-9]|$)/i.test(url)) return '720p';
  if (/(?:^|[^0-9])576p?(?:[^0-9]|$)/i.test(url)) return '576p';
  if (/(?:^|[^0-9])480p?(?:[^0-9]|$)/i.test(url)) return '480p';
  if (/(?:hd|hq|fhd|uhd)(?:[^a-z]|$)/i.test(url)) return t('customMedia.hd');
  return '';
}

export function readLocalFavs(key: string): string[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(key) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function parseLineLabel(submit: string, idx: number): { name: string; meta: string; bad: boolean } {
  const match = /^([^(]+?)(?:\s*\(([^)]+)\))?$/.exec(submit.trim());
  const rawName = match?.[1]?.trim() || t('customMedia.lineNumber', { p0: idx + 1 });
  const name = /^\u64ad\u653e$/.test(rawName) ? t('customMedia.lineNumber', { p0: idx + 1 }) : rawName;
  const rawMeta = match?.[2]?.trim() ?? '';
  const bad = /\u6807\u9519/.test(submit);
  const meta = rawMeta
    .split('·')
    .map((s) => s.trim())
    .filter((s) => s && s !== t('customMedia.markFaulty'))
    .join(' · ');
  return { name, meta, bad };
}

export function formatSpeed(bps: number | null): string {
  if (bps === null || !Number.isFinite(bps) || bps < 0) return '';
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${Math.round(bps / 1024)} KB/s`;
  return `${Math.round(bps)} B/s`;
}

export function formatResolution(w: number, h: number): string {
  if (!w || !h) return '';
  if (h >= 2100 || w >= 3800) return '4K';
  if (h >= 1000) return '1080p';
  if (h >= 700) return '720p';
  if (h >= 540) return '576p';
  if (h >= 460) return '480p';
  return `${w}×${h}`;
}

export function formatLatency(probe?: LineProbe): { text: string; tone: string } | null {
  if (!probe || probe.state === 'skipped') return null;
  if (probe.state === 'testing') return { text: t('customMedia.testingSpeed'), tone: '' };
  if (probe.state === 'mixed') return { text: t('customMedia.httpSource'), tone: '' };
  if (probe.state === 'dead') return { text: t('customMedia.unavailable', { p0: probe.status }), tone: 'is-slow' };
  if (probe.state === 'cors') return { text: t('customMedia.crossOriginRestricted'), tone: 'is-slow' };
  if (probe.state === 'timeout') return { text: t('customMedia.timedOut'), tone: 'is-slow' };
  if (probe.ms >= 1000) return { text: `${(probe.ms / 1000).toFixed(1)}s`, tone: 'is-slow' };
  return { text: `${probe.ms}ms`, tone: probe.ms < 320 ? 'is-fast' : 'is-mid' };
}

export async function measureLineLatency(url: string, signal: AbortSignal, activeUrl?: string): Promise<LineProbe> {
  if (activeUrl) {
    try {
      if (new URL(url).host === new URL(activeUrl).host) {
        return { state: 'skipped', at: Date.now() };
      }
    } catch {}
  }
  if (typeof window !== 'undefined' && window.location.protocol === 'https:' && url.startsWith('http:')) {
    return { state: 'mixed', at: Date.now() };
  }
  const abort = new AbortController();
  let timedOut = false;
  const onAbort = () => abort.abort();
  signal.addEventListener('abort', onAbort, { once: true });
  const timer = window.setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, 3000);
  const started = performance.now();
  try {
    const res = await fetch(url, { mode: 'cors', cache: 'no-store', credentials: 'omit', signal: abort.signal });
    const ms = Math.max(1, Math.round(performance.now() - started));
    void res.body?.cancel().catch(() => {});
    abort.abort();
    if (!res.ok) return { state: 'dead', status: res.status, at: Date.now() };
    return { state: 'ok', ms, at: Date.now() };
  } catch {
    return { state: timedOut ? 'timeout' : 'cors', at: Date.now() };
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener('abort', onAbort);
  }
}

export function preconnectOrigins(urls: string[]) {
  if (typeof document === 'undefined' || !document.head) return;
  const seen = new Set<string>();
  for (const raw of urls) {
    if (seen.size >= 6) break;
    try {
      const origin = new URL(raw).origin;
      if (seen.has(origin)) continue;
      seen.add(origin);
      if (document.head.querySelector(`link[rel="preconnect"][href="${origin}"]`)) continue;
      const link = document.createElement('link');
      link.rel = 'preconnect';
      link.href = origin;
      document.head.append(link);
    } catch {}
  }
}

export function findChannelItem(
  lists: VideoItem[][],
  video: Video | undefined,
  activeChannelId: string,
): VideoItem | undefined {
  if (!video) return undefined;
  if (activeChannelId) {
    for (const list of lists) {
      const exact = list.find((item) =>
        item.forms?.some((f) => f.id === 'live-play' && String(f.values?.channel ?? '') === activeChannelId),
      );
      if (exact) return exact;
    }
  }
  if (video.url) {
    for (const list of lists) {
      const byProbe = list.find((item) =>
        item.forms?.some((f) => f.id === 'live-play' && String(f.values?.probe ?? '') === video.url),
      );
      if (byProbe) return byProbe;
    }
  }
  // Fallback by title: if duplicate channel titles exist across groups, prefer the bucket with the most lines.
  let best: VideoItem | undefined;
  let bestCount = -1;
  for (const list of lists) {
    for (const item of list) {
      if (item.title !== video.title) continue;
      const count = item.forms?.filter((f) => f.id === 'live-play').length ?? 0;
      if (count > bestCount) {
        best = item;
        bestCount = count;
      }
    }
  }
  return best;
}

export const sameChannel = (video: Video | undefined, item: VideoItem) => Boolean(video && video.title === item.title);
export const isLandscapeSheet = () =>
  typeof window !== 'undefined' && (window.innerWidth >= 721 || window.innerWidth > window.innerHeight);
