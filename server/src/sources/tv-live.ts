import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { join } from 'node:path';
import { badRequest } from '../lib/errors.ts';
import type { ExtensionPage } from './extensions.ts';
import type { SourceContext } from './types.ts';
import type { PlaybackRequest } from './source-playback.ts';
import { openPublicHttp, publicHttpUrl, readPublicText, upstreamError } from './public-http.ts';
import { pruneTvDiskCache } from '../tv/config.ts';

const DEFAULT_LIVE_SOURCE = 'iptv';
const lists: Array<{ id: string; name: string; url: string; ua?: string }> = [
  { id: 'iptv', name: '国内央视与卫视（咪咕/电信）', url: 'https://raw.githubusercontent.com/Supprise0901/TVBox_live/main/live.txt' },
  { id: 'guovin', name: '海外央视与卫视（Guovin IPv4）', url: 'https://raw.githubusercontent.com/Guovin/iptv-api/gd/output/ipv4/result.m3u' },
  { id: 'xc-live', name: 'Yoursmile 直播', url: 'https://raw.githubusercontent.com/yoursmile66/TVBox/main/live.txt' },
  {
    id: 'combined',
    name: '综合直播',
    url: 'http://193.123.86.190:14888/TV/iptv.php',
    ua: 'bingcha/1.1 (mianfeifenxiang)',
  },
  { id: 'huya', name: '虎牙一起看', url: 'https://sub.ottiptv.cc/huyayqk.m3u' },
  { id: 'douyu', name: '斗鱼一起看', url: 'https://sub.ottiptv.cc/douyuyqk.m3u' },
  { id: 'yy', name: 'YY 轮播', url: 'https://sub.ottiptv.cc/yylunbo.m3u' },
];

// Upstream lists contain mislabeled, LAN-only, 403/502, NXDOMAIN, or timeout hosts; demote them below working lines.
const KNOWN_BAD_LIVE_URLS = new Set(['http://120.76.248.139/live/bfgd/4200000489.m3u8']);
const KNOWN_BAD_LIVE_HOSTS = new Set([
  '120.76.248.139',
  '58.57.40.22:9901',
  'iptv.huuc.edu.cn',
  'hlsal-ldvt.qing.mgtv.com',
  '139.227.221.147:9901',
  '182.150.23.74:808',
  '8.138.7.223',
  'p2.bdstatic.com',
  'bztv.tvbus.cc:8081',
  'myip.pdtvhd.com',
  'hlsztemgsplive.miguvideo.com:8080',
  'mtayeh.ottb.xyz',
  'cfss.cc',
  'live.264788.xyz',
  '124.90.45.52:9901',
]);
const LIVE_CACHE_TTL_MS = 30 * 60_000;
const PREFS_KEY = 'tv-live-prefs';

function isKnownBadUrl(raw: string): boolean {
  if (KNOWN_BAD_LIVE_URLS.has(raw)) return true;
  try {
    const parsed = new URL(raw);
    return KNOWN_BAD_LIVE_HOSTS.has(parsed.host.toLowerCase()) || KNOWN_BAD_LIVE_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function canonicalLiveUrl(url: URL): string {
  const copy = new URL(url.href);
  if (copy.search === '?') copy.search = '';
  return copy.href;
}

function dedupeKeyForLine(raw: string): string {
  try {
    const parsed = new URL(raw);
    return parsed.host.toLowerCase() + parsed.pathname + (parsed.search === '?' ? '' : parsed.search);
  } catch {
    return raw;
  }
}

export interface LiveChannel {
  id: string;
  title: string;
  group: string;
  url: string;
  headers: Record<string, string>;
}

export interface CustomLiveSource {
  id: string;
  name: string;
  url: string;
}

export interface LivePrefs {
  favorites: string[];
  preferred: Record<string, string>;
  demoted: string[];
  defaultSource?: string;
  customSources: CustomLiveSource[];
}

const emptyPrefs = (): LivePrefs => ({ favorites: [], preferred: {}, demoted: [], customSources: [] });

async function readPrefs(ctx: SourceContext): Promise<LivePrefs> {
  try {
    const raw = await ctx.storage?.get(PREFS_KEY);
    if (typeof raw !== 'string') return emptyPrefs();
    const parsed = JSON.parse(raw) as Partial<LivePrefs>;
    const favorites = Array.isArray(parsed.favorites)
      ? parsed.favorites.filter((x): x is string => typeof x === 'string').slice(0, 500)
      : [];
    const demoted = Array.isArray(parsed.demoted)
      ? parsed.demoted.filter((x): x is string => typeof x === 'string').slice(0, 500)
      : [];
    const preferred: Record<string, string> = {};
    if (parsed.preferred && typeof parsed.preferred === 'object' && !Array.isArray(parsed.preferred)) {
      for (const [k, v] of Object.entries(parsed.preferred).slice(0, 500)) {
        if (typeof v === 'string' && v.length <= 64) preferred[k.slice(0, 120)] = v;
      }
    }
    const defaultSource =
      typeof parsed.defaultSource === 'string' && parsed.defaultSource.length <= 80 ? parsed.defaultSource : undefined;
    const customSources: CustomLiveSource[] = [];
    if (Array.isArray(parsed.customSources)) {
      const seenIds = new Set<string>();
      for (const entry of parsed.customSources) {
        if (customSources.length >= 20 || !entry || typeof entry !== 'object') continue;
        const id = typeof entry.id === 'string' && /^custom-[a-z0-9_-]{1,32}$/.test(entry.id) ? entry.id : '';
        const name = typeof entry.name === 'string' ? entry.name.trim().slice(0, 60) : '';
        const url = typeof entry.url === 'string' ? entry.url.trim().slice(0, 2048) : '';
        if (!id || !name || !url || seenIds.has(id)) continue;
        try {
          publicHttpUrl(url);
          seenIds.add(id);
          customSources.push({ id, name, url });
        } catch {}
      }
    }
    return { favorites, preferred, demoted, customSources, ...(defaultSource ? { defaultSource } : {}) };
  } catch {
    return emptyPrefs();
  }
}

async function writePrefs(ctx: SourceContext, prefs: LivePrefs): Promise<void> {
  try {
    await ctx.storage?.set(PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}

/** Read channel lists, never HLS segment lists or executable TVBox scripts. */
export function parseLiveList(body: string, base: URL): { channels: LiveChannel[]; unsupported: number } {
  const channels: LiveChannel[] = [],
    seen = new Set<string>();
  let title = '',
    group = '未分组',
    headers: Record<string, string> = {},
    unsupported = 0;
  function add(name: string, raw: string) {
    if (!name || !raw || name.length > 300 || channels.length >= 5000) return;
    if (/更新时间/.test(group) || group === '历年春晚' || /测试$/.test(name)) return;
    try {
      const [addressWithLabel, suffix] = raw.split('|', 2);
      const address = addressWithLabel!.split('$', 1)[0]!;
      const requestHeaders = { ...headers };
      if (suffix)
        for (const [key, value] of new URLSearchParams(suffix)) {
          const normalized = key.toLowerCase();
          if (normalized === 'user-agent') requestHeaders['User-Agent'] = value;
          else if (normalized === 'referer') requestHeaders.Referer = value;
          else if (normalized === 'origin') requestHeaders.Origin = value;
        }
      for (const value of Object.values(requestHeaders))
        if (value.length > 2048 || /[\r\n\0]/.test(value)) throw Error();
      const url = publicHttpUrl(address!.trim(), base);
      if (/\.(?:mpd|mkv|mp3|aac)$/i.test(url.pathname)) throw Error();
      if (/(?:^|\/)audio\/|_audio\//i.test(url.pathname) || url.hostname.toLowerCase() === 'satellitepull.cnr.cn') throw Error();
      if (/\/feiyang666999\/testvideo\//i.test(url.pathname) || /(?:^|\.)kwimgs\.com$/i.test(url.hostname)) return;
      const normalizedHref = canonicalLiveUrl(url);
      const id = createHash('sha256')
        .update(group + '\0' + name + '\0' + normalizedHref)
        .digest('hex')
        .slice(0, 24);
      if (seen.has(id)) return;
      seen.add(id);
      channels.push({ id, title: name.trim(), group: group.slice(0, 120), url: normalizedHref, headers: requestHeaders });
    } catch {
      unsupported++;
    }
  }
  const m3u = /^\s*#EXTM3U\b/.test(body.replace(/^\uFEFF/, ''));
  if (!m3u && !body.includes('#genre#')) throw badRequest('直播来源不是 M3U 或 TXT 频道列表', 'TV_LIVE_FORMAT');
  if (m3u && /#EXT-X-(?:TARGETDURATION|MEDIA-SEQUENCE):/.test(body))
    throw badRequest('请填写频道列表，不是单个直播的分片清单', 'TV_LIVE_FORMAT');
  for (const line of body.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    const value = line.trim();
    if (!value) continue;
    if (value.startsWith('#EXTINF:')) {
      const end = /,(?=(?:[^"]*"[^"]*")*[^"]*$)/.exec(value);
      title = end ? value.slice(end.index + 1).trim() : '';
      group = /group-title="([^"]*)"/i.exec(value)?.[1]?.trim() || '未分组';
      headers = {};
      const ua = /http-user-agent="([^"]*)"/i.exec(value)?.[1];
      if (ua) headers['User-Agent'] = ua;
    } else if (value.startsWith('#EXTGRP:')) group = value.slice(8).trim() || '未分组';
    else if (value.startsWith('#EXTVLCOPT:http-user-agent='))
      headers['User-Agent'] = value.slice(value.indexOf('=') + 1);
    else if (value.startsWith('#EXTVLCOPT:http-referrer=')) headers.Referer = value.slice(value.indexOf('=') + 1);
    else if (!value.startsWith('#')) {
      if (m3u) {
        if (title) add(title, value);
        title = '';
        headers = {};
      } else {
        const comma = value.indexOf(',');
        if (comma < 1) continue;
        const name = value.slice(0, comma).trim(),
          address = value.slice(comma + 1).trim();
        if (address === '#genre#') group = name;
        else {
          headers = {};
          for (const part of address.split(/#(?=https?:\/\/)/i)) add(name, part);
        }
      }
    }
  }
  return { channels, unsupported };
}

interface LiveCacheEntry {
  value: ReturnType<typeof parseLiveList>;
  hash: string;
  etag?: string;
  updatedAt: number;
  expires: number;
  refreshing?: Promise<void>;
}

interface DiskLiveCache {
  body: string;
  finalUrl: string;
  hash: string;
  etag?: string;
  savedAt: number;
}

function readDiskCache(dir: string | undefined, url: string): LiveCacheEntry | undefined {
  if (!dir) return undefined;
  try {
    const file = join(dir, 'live-' + createHash('sha256').update(url).digest('hex').slice(0, 24) + '.json');
    const saved = JSON.parse(readFileSync(file, 'utf8')) as DiskLiveCache;
    if (typeof saved.body !== 'string' || typeof saved.finalUrl !== 'string') return undefined;
    const value = parseLiveList(saved.body, new URL(saved.finalUrl));
    if (!value.channels.length) return undefined;
    const savedAt = typeof saved.savedAt === 'number' && Number.isFinite(saved.savedAt) ? saved.savedAt : 0;
    return {
      value,
      hash: saved.hash || createHash('sha256').update(saved.body).digest('hex').slice(0, 12),
      ...(saved.etag ? { etag: saved.etag } : {}),
      updatedAt: savedAt,
      expires: savedAt + LIVE_CACHE_TTL_MS,
    };
  } catch {
    return undefined;
  }
}

function writeDiskCache(dir: string | undefined, url: string, payload: DiskLiveCache): void {
  if (!dir) return;
  try {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, 'live-' + createHash('sha256').update(url).digest('hex').slice(0, 24) + '.json');
    const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
    writeFileSync(tmp, JSON.stringify(payload));
    renameSync(tmp, file);
    pruneTvDiskCache(dir, 'live-', 24);
  } catch {}
}

const zhCollator = new Intl.Collator('zh-CN', { numeric: true });
const QUALITY_SUFFIX_RE = /[\s_-]*(?:[48]k|uhd|fhd|hd|sd|1080p|720p|480p|超高清|超清|高清|标清|蓝光)+$/i;

function liveChannelSortKey(title: string, index: number) {
  const t = title.trim();
  const cctv = /^cctv[-\s]*(\d+)(\+)?(.*)$/i.exec(t);
  if (cctv) {
    const extra = cctv[3]!.trim();
    return { tier: 0, num: Number(cctv[1]), plus: cctv[2] ? 1 : 0, hasExtra: extra ? 1 : 0, extra, base: t, t, index };
  }
  if (/^(?:cctv|cgtn|cetv)/i.test(t)) {
    return { tier: 1, num: 0, plus: 0, hasExtra: 0, extra: '', base: t, t, index };
  }
  if (t.includes('卫视')) {
    const base = t.replace(QUALITY_SUFFIX_RE, '').trim() || t;
    return { tier: 2, num: 0, plus: 0, hasExtra: base !== t ? 1 : 0, extra: '', base, t, index };
  }
  return { tier: 3, num: 0, plus: 0, hasExtra: 0, extra: '', base: '', t, index };
}

function compareLiveChannels(
  a: ReturnType<typeof liveChannelSortKey>,
  b: ReturnType<typeof liveChannelSortKey>,
): number {
  if (a.tier !== b.tier) return a.tier - b.tier;
  if (a.tier === 0) {
    return (
      a.num - b.num ||
      a.plus - b.plus ||
      a.hasExtra - b.hasExtra ||
      zhCollator.compare(a.extra, b.extra) ||
      a.index - b.index
    );
  }
  if (a.tier === 1) return zhCollator.compare(a.t, b.t) || a.index - b.index;
  if (a.tier === 2) {
    return (
      zhCollator.compare(a.base, b.base) ||
      a.hasExtra - b.hasExtra ||
      zhCollator.compare(a.t, b.t) ||
      a.index - b.index
    );
  }
  return a.index - b.index;
}

export function createLiveTv(
  open = openPublicHttp,
  imported?: (ctx: SourceContext) => Promise<Array<{ id: string; name: string; url: string; ua?: string }>>,
  cacheDir = process.env.DATA_DIR ? join(process.env.DATA_DIR, 'tv-cache') : undefined,
) {
  const cache = new Map<string, LiveCacheEntry>();
  const inflight = new Map<string, Promise<LiveCacheEntry>>();
  const setCached = (key: string, entry: LiveCacheEntry) => {
    if (cache.has(key)) cache.delete(key);
    else if (cache.size >= 16) cache.delete(cache.keys().next().value!);
    cache.set(key, entry);
  };

  async function fetchLiveSource(
    source: { url: string; ua?: string },
    previous: LiveCacheEntry | undefined,
    signal: AbortSignal,
    force = false,
  ): Promise<LiveCacheEntry> {
    const reqHeaders: Record<string, string> = {
      'User-Agent': 'ua' in source && typeof source.ua === 'string' ? source.ua : 'okhttp/4.12.0',
      'accept-encoding': 'gzip, deflate',
      ...(!force && previous?.etag ? { 'if-none-match': previous.etag } : {}),
    };
    const { response, url } = await open(publicHttpUrl(source.url), reqHeaders, signal);
    const now = Date.now();
    if (response.statusCode === 304 && previous) {
      response.destroy();
      const renewed: LiveCacheEntry = { ...previous, updatedAt: now, expires: now + LIVE_CACHE_TTL_MS };
      delete renewed.refreshing;
      setCached(source.url, renewed);
      return renewed;
    }
    if (response.statusCode !== 200 || /^video\//i.test(String(response.headers['content-type'] ?? ''))) {
      response.destroy();
      throw upstreamError();
    }
    const body = await readPublicText(response);
    const hash = createHash('sha256').update(body).digest('hex').slice(0, 12);
    const etag = typeof response.headers.etag === 'string' ? response.headers.etag : undefined;
    if (previous && previous.hash === hash && !force) {
      const renewed: LiveCacheEntry = {
        ...previous,
        ...(etag ? { etag } : {}),
        updatedAt: now,
        expires: now + LIVE_CACHE_TTL_MS,
      };
      delete renewed.refreshing;
      setCached(source.url, renewed);
      writeDiskCache(cacheDir, source.url, { body, finalUrl: url.href, hash, ...(etag ? { etag } : {}), savedAt: now });
      return renewed;
    }
    const value = parseLiveList(body, url);
    if (!value.channels.length) throw badRequest('直播来源没有网页可用的频道，请换一个来源', 'TV_LIVE_EMPTY');
    const entry: LiveCacheEntry = {
      value,
      hash,
      ...(etag ? { etag } : {}),
      updatedAt: now,
      expires: now + LIVE_CACHE_TTL_MS,
    };
    setCached(source.url, entry);
    writeDiskCache(cacheDir, source.url, { body, finalUrl: url.href, hash, ...(etag ? { etag } : {}), savedAt: now });
    return entry;
  }

  return async function livePage(
    ctx: SourceContext,
    values: Record<string, unknown>,
    mode: boolean | 'live' | 'live-play' | 'live-pref',
  ): Promise<ExtensionPage> {
    const action = typeof mode === 'boolean' ? (mode ? 'live-play' : 'live') : mode;
    const config = ctx.instance.config as { liveUrl?: string } | null;
    const defaults = [...lists, ...((await imported?.(ctx)) ?? [])];
    let prefs = await readPrefs(ctx);
    let prefsDirty = false;
    let overrideSourceId: string | undefined;

    if (action === 'live-pref') {
      const op = String(values.op ?? '');
      const title = typeof values.title === 'string' ? values.title.trim().slice(0, 120) : '';
      const channelId = typeof values.channel === 'string' ? values.channel.trim().slice(0, 64) : '';
      if (op === 'favorite' && title) {
        prefs.favorites = prefs.favorites.includes(title)
          ? prefs.favorites.filter((x) => x !== title)
          : [title, ...prefs.favorites].slice(0, 500);
        prefsDirty = true;
      } else if (op === 'prefer' && title && channelId) {
        prefs.preferred[title] = channelId;
        prefs.demoted = prefs.demoted.filter((id) => id !== channelId);
        prefsDirty = true;
      } else if (op === 'demote' && channelId) {
        if (!prefs.demoted.includes(channelId)) prefs.demoted = [channelId, ...prefs.demoted].slice(0, 500);
        if (title && prefs.preferred[title] === channelId) delete prefs.preferred[title];
        prefsDirty = true;
      } else if (op === 'undemote' && channelId) {
        prefs.demoted = prefs.demoted.filter((id) => id !== channelId);
        prefsDirty = true;
      } else if (op === 'save-source') {
        const name = typeof values.name === 'string' ? values.name.trim().slice(0, 60) : '';
        const rawUrl = typeof values.url === 'string' ? values.url.trim().slice(0, 2048) : '';
        if (!name || !rawUrl) throw badRequest('请填写直播源名称和 M3U/TXT 地址');
        const validated = publicHttpUrl(rawUrl).href;
        // Validate the remote list up front so broken/non-M3U URLs never pollute saved sources.
        await fetchLiveSource({ url: validated }, undefined, ctx.signal, true);
        // Re-read after the network fetch so concurrent favorites/demotes are not overwritten.
        prefs = await readPrefs(ctx);
        const editId =
          typeof values.sourceId === 'string' && /^custom-[a-z0-9_-]{1,32}$/.test(values.sourceId)
            ? values.sourceId
            : '';
        const existingIdx = editId ? prefs.customSources.findIndex((s) => s.id === editId) : -1;
        let savedId: string;
        if (existingIdx >= 0) {
          savedId = editId;
          prefs.customSources[existingIdx] = { id: savedId, name, url: validated };
        } else {
          if (prefs.customSources.length >= 20) throw badRequest('最多创建 20 个自定义直播源');
          savedId = 'custom-' + createHash('sha256').update(validated + '\0' + Date.now()).digest('hex').slice(0, 8);
          prefs.customSources.push({ id: savedId, name, url: validated });
        }
        if (values.makeDefault === true) prefs.defaultSource = savedId;
        overrideSourceId = savedId;
        prefsDirty = true;
      } else if (op === 'delete-source') {
        const targetId = typeof values.sourceId === 'string' ? values.sourceId.trim() : '';
        const before = prefs.customSources.length;
        prefs.customSources = prefs.customSources.filter((s) => s.id !== targetId);
        if (prefs.customSources.length !== before) {
          if (prefs.defaultSource === targetId) delete prefs.defaultSource;
          prefsDirty = true;
        }
      }
      if (prefsDirty) {
        await writePrefs(ctx, prefs);
        prefsDirty = false;
      }
    }

    const sources = [
      ...defaults,
      ...prefs.customSources,
      ...(config?.liveUrl ? [{ id: 'custom', name: '自定义直播', url: config.liveUrl }] : []),
    ];

    const rawRequested = typeof values.source === 'string' && values.source ? values.source : undefined;
    const isDeleteFallback = action === 'live-pref' && values.op === 'delete-source' && rawRequested && !sources.some((s) => s.id === rawRequested);
    const requestedSource = overrideSourceId ?? (isDeleteFallback ? undefined : rawRequested);
    const sourceId = requestedSource ?? (prefs.defaultSource && sources.some((s) => s.id === prefs.defaultSource) ? prefs.defaultSource : DEFAULT_LIVE_SOURCE);
    const source = sources.find((s) => s.id === sourceId);
    if (!source) throw badRequest('未知直播来源');
    if (values.saveSource === true && requestedSource && requestedSource !== prefs.defaultSource) {
      prefs.defaultSource = requestedSource;
      prefsDirty = true;
    }

    let entry = cache.get(source.url) ?? readDiskCache(cacheDir, source.url);
    if (entry && !cache.has(source.url)) setCached(source.url, entry);
    const forceRefresh = values.refresh === true;
    if (!entry || forceRefresh) {
      const pending = !forceRefresh ? inflight.get(source.url) : undefined;
      if (pending) {
        entry = await pending;
      } else {
        const req = fetchLiveSource(source, entry, ctx.signal, forceRefresh).finally(() => {
          if (inflight.get(source.url) === req) inflight.delete(source.url);
        });
        inflight.set(source.url, req);
        entry = await req;
      }
    } else if (entry.expires <= Date.now() && !entry.refreshing) {
      // Serve stale cache immediately and refresh silently in the background.
      const current = entry;
      current.refreshing = fetchLiveSource(source, current, AbortSignal.timeout(15_000))
        .then(() => undefined)
        .catch(() => {
          current.expires = Date.now() + 5 * 60_000;
          delete current.refreshing;
        });
    }

    const { channels, unsupported } = entry.value;
    const playing = action === 'live-play';
    let playedChannel: LiveChannel | undefined;
    if (playing) {
      // Optional atomic demote on line switch so client never races live-pref + live-play.
      const demoteId = typeof values.demote === 'string' ? values.demote.trim().slice(0, 64) : '';
      const demoteTitle = typeof values.demoteTitle === 'string' ? values.demoteTitle.trim().slice(0, 120) : '';
      if (demoteId) {
        if (!prefs.demoted.includes(demoteId)) prefs.demoted = [demoteId, ...prefs.demoted].slice(0, 500);
        if (demoteTitle && prefs.preferred[demoteTitle] === demoteId) delete prefs.preferred[demoteTitle];
        prefsDirty = true;
      }
      playedChannel = channels.find((c) => c.id === values.channel);
      if (!playedChannel) throw badRequest('频道已更新，请刷新列表后重选', 'TV_LIVE_CHANNEL');
      if (values.prefer === true && !prefs.demoted.includes(playedChannel.id)) {
        if (prefs.preferred[playedChannel.title] !== playedChannel.id) {
          prefs.preferred[playedChannel.title] = playedChannel.id;
          prefsDirty = true;
        }
      }
    }
    if (prefsDirty) await writePrefs(ctx, prefs);

    const rawGroups = [...new Set(channels.map((c) => c.group))];
    const cctvGroups = new Set(channels.filter((c) => /^cctv/i.test(c.title)).map((c) => c.group));
    // Surface groups containing CCTV ahead of regional groups when a list puts local channels first.
    const groups =
      cctvGroups.size > 0 && rawGroups.length > 1 && !cctvGroups.has(rawGroups[0]!)
        ? [...rawGroups.filter((g) => cctvGroups.has(g)), ...rawGroups.filter((g) => !cctvGroups.has(g))]
        : rawGroups;
    const groupOrder = new Map(groups.map((g, idx) => [g, idx]));
    const group = typeof values.group === 'string' && groups.includes(values.group) ? values.group : '';
    const query = typeof values.query === 'string' ? values.query.trim().slice(0, 120) : '';
    const favoritesOnly = values.favoritesOnly === true;
    const favoriteSet = favoritesOnly ? new Set(prefs.favorites) : undefined;
    const page = Number(values.page ?? 1);
    if (!Number.isInteger(page) || page < 1 || page > 100) throw badRequest('无效直播页码');
    const filtered = channels.filter(
      (c) =>
        (!favoriteSet || favoriteSet.has(c.title)) &&
        (!group || c.group === group) &&
        (!query || c.title.toLocaleLowerCase().includes(query.toLocaleLowerCase())),
    );
    const demotedSet = new Set(prefs.demoted);
    const grouped: Array<{
      title: string;
      group: string;
      lines: LiveChannel[];
      sortKey: ReturnType<typeof liveChannelSortKey>;
    }> = [];
    const byKey = new Map<string, (typeof grouped)[number]>();
    for (const channel of filtered) {
      const normalizedTitle = channel.title.toLocaleLowerCase().replace(/^cctv[-\s]+(?=\d)/, 'cctv');
      const key = channel.group + '\0' + normalizedTitle;
      let bucket = byKey.get(key);
      if (!bucket) {
        bucket = {
          title: channel.title,
          group: channel.group,
          lines: [],
          sortKey: liveChannelSortKey(channel.title, grouped.length),
        };
        byKey.set(key, bucket);
        grouped.push(bucket);
      }
      bucket.lines.push(channel);
    }
    grouped.sort(
      (a, b) =>
        (groupOrder.get(a.group) ?? 0) - (groupOrder.get(b.group) ?? 0) ||
        compareLiveChannels(a.sortKey, b.sortKey),
    );
    // Keep line numbering stable (HTTPS domain -> HTTPS IP -> HTTP domain -> HTTP IP -> demoted);
    // domain CDNs generally send CORS headers while bare-IP ISP relays rarely do.
    const lineScore = (channel: LiveChannel) => {
      if (demotedSet.has(channel.id) || isKnownBadUrl(channel.url)) return -1;
      let domain = false;
      try {
        domain = !isIP(new URL(channel.url).hostname.replace(/^\[|\]$/g, ''));
      } catch {}
      if (channel.url.startsWith('https:')) return domain ? 4 : 3;
      return domain ? 2 : 1;
    };
    for (const bucket of grouped) {
      bucket.lines.sort((a, b) => lineScore(b) - lineScore(a));
      const seenLine = new Set<string>();
      bucket.lines = bucket.lines.filter((line) => {
        const key = dedupeKeyForLine(line.url);
        if (seenLine.has(key)) return false;
        seenLine.add(key);
        return true;
      });
    }
    const pageSize = values.limit === 200 ? 200 : 50;
    const selected = grouped.slice((page - 1) * pageSize, page * pageSize);
    const formValues = { source: source.id, group, query, ...(pageSize === 200 ? { limit: 200 } : {}) };
    const prefsHash = createHash('sha256')
      .update([entry.hash, source.id, group, query, page, favoritesOnly ? '1' : '0', JSON.stringify(prefs)].join('\0'))
      .digest('hex')
      .slice(0, 12);
    const result: ExtensionPage = {
      title: 'TV 直播',
      activeTab: 'live',
      tabs: [{ id: 'live', title: '直播', forms: [] }],
      description: '选择频道直接播放。列表标明 HTTPS / HTTP，HTTP 频道可选择本机播放器、新网页打开或手动确认服务器转发。',
      forms: [
        {
          id: 'live',
          title: '选择频道',
          submit: '查看频道',
          values: formValues,
          fields: [
            {
              key: 'source',
              label: '直播来源',
              type: 'select',
              options: sources.map((s) => ({ value: s.id, label: s.name })),
            },
            {
              key: 'group',
              label: '频道分组',
              type: 'select',
              options: [{ value: '', label: '全部分组' }, ...groups.map((value) => ({ value, label: value }))],
            },
            { key: 'query', label: '频道名称', type: 'text', placeholder: '搜索 CCTV、卫视或频道名' },
          ],
        },
      ],
      sections: [
        {
          title: `频道列表（${grouped.length}）`,
          emptyText: '没有匹配频道，请换分组或关键词。',
          items: selected.map((channel) => {
            const hasHttps = channel.lines.some((line) => line.url.startsWith('https:'));
            const hasHttp = channel.lines.some((line) => line.url.startsWith('http:'));
            const protoLabel = hasHttps && hasHttp ? 'HTTPS / HTTP' : hasHttps ? 'HTTPS' : 'HTTP';
            const lineCount = Math.min(channel.lines.length, 16);
            return {
              title: channel.title,
              description: `${channel.group} · ${protoLabel}` + (lineCount > 1 ? ` · ${lineCount} 条线路` : ''),
              forms: channel.lines.slice(0, 16).map((line, index) => {
                const proto = line.url.startsWith('https:') ? 'HTTPS' : 'HTTP';
                let host = '';
                try {
                  host = new URL(line.url).hostname.replace(/^www\./, '').slice(0, 24);
                } catch {}
                const bad = demotedSet.has(line.id) || isKnownBadUrl(line.url);
                const meta = [proto, host, bad ? '标错' : ''].filter(Boolean).join(' · ');
                return {
                  id: 'live-play',
                  title: channel.title,
                  submit: lineCount > 1 ? `线路 ${index + 1} (${meta})` : `播放 (${meta})`,
                  fields: [],
                  values: { ...formValues, page, channel: line.id, probe: line.url },
                };
              }),
            };
          }),
        },
      ],
      outputs: [
        {
          title: '直播源订阅',
          format: 'json',
          text: JSON.stringify({ name: source.name, url: source.url, updatedAt: entry.updatedAt }),
        },
        {
          title: '直播偏好',
          format: 'json',
          text: JSON.stringify({
            version: prefsHash,
            source: source.id,
            favorites: prefs.favorites,
            demoted: prefs.demoted,
            preferred: prefs.preferred,
            customSources: prefs.customSources,
          }),
        },
      ],
      notice: `共 ${grouped.length} 个频道（${channels.length} 条线路）${unsupported ? `，已过滤 ${unsupported} 个音频或不支持网页播放的地址` : ''}。频道可用性取决于直播源。`,
    };
    if (page > 1)
      result.forms.push({
        id: 'live',
        title: '上一页',
        submit: '上一页',
        fields: [],
        values: { ...formValues, page: page - 1 },
      });
    if (grouped.length > page * pageSize)
      result.forms.push({
        id: 'live',
        title: '下一页',
        submit: '下一页',
        fields: [],
        values: { ...formValues, page: page + 1 },
      });
    if (playedChannel) {
      const playback: PlaybackRequest = {
        title: playedChannel.title,
        url: playedChannel.url,
        headers: {
          'User-Agent': 'ua' in source && typeof source.ua === 'string' ? source.ua : 'okhttp/4.12.0',
          ...playedChannel.headers,
        },
        kind: /\.mp4$/i.test(new URL(playedChannel.url).pathname) ? 'file' : 'hls',
      };
      result.playback = playback;
    }
    return result;
  };
}
