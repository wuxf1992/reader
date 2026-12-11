import { badRequest } from '../lib/errors.ts';
import { openPublicHttp, publicHttpUrl, readPublicText } from '../sources/public-http.ts';
import { record, type TvObject, type TvRule } from './config.ts';

export interface TvFetchOptions {
  page?: number;
  signal?: AbortSignal;
  open?: typeof openPublicHttp;
}

const DEFAULT_UA = 'okhttp/4.12.0';
const DIRECT_MEDIA_RE = /\.(?:m3u8|mp4|flv|mkv|webm|ts)(?:[?#]|$)/i;
const MEDIA_MIME_RE = /^(?:video|audio)\//i;
const BINARY_MIME_RE = /mpegurl|octet-stream/i;
const SAFE_HEADER_KEYS = new Set(['user-agent', 'referer', 'origin', 'accept-language']);
const XBPQ_URL_KEYS = ['主页url', '分类url', '搜索url'] as const;

const str = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
const arr = (v: unknown): TvObject[] => (Array.isArray(v) ? v.map(record) : []);

function decodeHtml(input: string): string {
  return input
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function decodeRawAttr(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\\\//g, '/')
    .trim();
}

/** Extract all substrings between `start&&end` markers; supports `||` fallback alternatives. */
export function splitBetween(html: string, pattern: string): string[] {
  if (!html || !pattern) return [];
  for (const branch of pattern.split('||')) {
    const clean = branch.trim();
    const sep = clean.indexOf('&&');
    if (sep < 0) continue;
    const start = clean.slice(0, sep);
    const end = clean.slice(sep + 2);
    if (!start && !end) continue;
    const out: string[] = [];
    let pos = 0;
    while (pos < html.length && out.length < 500) {
      const from = start ? html.indexOf(start, pos) : pos;
      if (from < 0) break;
      const contentStart = from + start.length;
      const to = end ? html.indexOf(end, contentStart) : html.length;
      if (to < 0) break;
      out.push(html.slice(contentStart, to));
      pos = to + Math.max(end.length, 1);
    }
    if (out.length) return out;
  }
  return [];
}

function extractFirst(html: string, pattern: string): string {
  return splitBetween(html, pattern)[0] ?? '';
}

function parseRuleHeaders(raw: unknown): Record<string, string> {
  const headers: Record<string, string> = {};
  if (typeof raw !== 'string' || !raw.trim()) return headers;
  for (const part of raw.split('#')) {
    const sep = part.indexOf('$');
    if (sep <= 0) continue;
    const key = part.slice(0, sep).trim();
    const val = part.slice(sep + 1).trim();
    if (!SAFE_HEADER_KEYS.has(key.toLowerCase()) || !val || val.length > 1024 || /[\r\n\0]/.test(val)) continue;
    headers[key] =
      val === 'MOBILE_UA'
        ? 'Mozilla/5.0 (Linux; Android 13; Mobile) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Mobile Safari/537.36'
        : val === 'PC_UA'
          ? 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Safari/537.36'
          : val;
  }
  return headers;
}

function sanitizeTemplateUrl(template: string): string {
  return template
    .split(';;')[0]!
    .split(';post;')[0]!
    .replace(/\[[^\]]*\]/g, '')
    .replace(/\{[^}]+\}/g, '1')
    .trim();
}

function validateXbpqUrlField(raw: string, homeBase?: URL): URL | null {
  const noFlags = raw.split(';;')[0]!.split(';post;')[0]!.trim();
  for (const match of noFlags.matchAll(/\[([^\]]+)\]/g)) {
    const inner = match[1]!.replace(/\{[^}]+\}/g, '1').trim();
    if (!inner) continue;
    if (/^[a-z][a-z0-9+.-]*:/i.test(inner)) {
      if (!/^https?:\/\//i.test(inner)) return null;
      try {
        publicHttpUrl(inner);
      } catch {
        return null;
      }
    } else if (inner.startsWith('/')) {
      if (!homeBase) return null;
      try {
        publicHttpUrl(inner, homeBase);
      } catch {
        return null;
      }
    }
  }
  const sample = sanitizeTemplateUrl(raw);
  if (!sample) return null;
  if (/^https?:\/\//i.test(sample)) {
    try {
      return publicHttpUrl(sample);
    } catch {
      return null;
    }
  }
  if (homeBase && !/^[a-z][a-z0-9+.-]*:/i.test(sample)) {
    try {
      return publicHttpUrl(sample, homeBase);
    } catch {
      return null;
    }
  }
  return null;
}

/** Validate an XBPQ JSON rule: must have at least one public http(s) URL; allows relative 分类url/搜索url when 主页url is valid. */
export function parseXbpqRule(raw: unknown): Record<string, unknown> | null {
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const cfg = obj as Record<string, unknown>;
  let homeBase: URL | undefined;
  const homeRaw = cfg['主页url'];
  if (homeRaw !== undefined && homeRaw !== '') {
    if (typeof homeRaw !== 'string') return null;
    const parsedHome = validateXbpqUrlField(homeRaw);
    if (!parsedHome) return null;
    homeBase = parsedHome;
  }
  let foundUrl = Boolean(homeBase);
  for (const key of XBPQ_URL_KEYS) {
    if (key === '主页url') continue;
    const val = cfg[key];
    if (val === undefined || val === '') continue;
    if (typeof val !== 'string') return null;
    if (!validateXbpqUrlField(val, homeBase)) return null;
    foundUrl = true;
  }
  return foundUrl ? cfg : null;
}

export function xbpqOrigin(cfg: Record<string, unknown>): string {
  const home = str(cfg['主页url']).trim();
  if (home) return publicHttpUrl(sanitizeTemplateUrl(home)).origin;
  for (const key of ['分类url', '搜索url'] as const) {
    const raw = str(cfg[key]).trim();
    if (raw) return publicHttpUrl(sanitizeTemplateUrl(raw)).origin;
  }
  throw badRequest('XBPQ 规则缺少有效公开地址', 'TV_SOURCE_FORMAT');
}

async function fetchPublicText(
  rawUrl: string,
  options: TvFetchOptions = {},
  extraHeaders: Record<string, string> = {},
  base?: URL,
  payload?: { method: 'POST'; body: Buffer },
): Promise<{ text: string; url: URL }> {
  const target = publicHttpUrl(rawUrl, base);
  const open = options.open ?? openPublicHttp;
  const signal = options.signal
    ? AbortSignal.any([options.signal, AbortSignal.timeout(10_000)])
    : AbortSignal.timeout(10_000);
  const { response, url } = await open(
    target,
    {
      'User-Agent': DEFAULT_UA,
      'accept-encoding': 'gzip, deflate',
      ...extraHeaders,
    },
    signal,
    undefined,
    payload,
  );
  const status = response.statusCode ?? 502;
  const mime = String(response.headers['content-type'] ?? '');
  if (status < 200 || status >= 300 || MEDIA_MIME_RE.test(mime) || BINARY_MIME_RE.test(mime)) {
    response.destroy();
    throw badRequest('来源访问失败，请换源', 'TV_SOURCE_UNAVAILABLE');
  }
  return { text: await readPublicText(response), url };
}

function getXbpqConfig(rule: TvRule): Record<string, unknown> {
  const cfg = parseXbpqRule(rule.xbpqConfig);
  if (!cfg) throw badRequest('XBPQ 规则无效或包含非公开地址', 'TV_SOURCE_FORMAT');
  return cfg;
}

function xbpqBaseUrl(rule: TvRule, cfg: Record<string, unknown>): URL {
  const home = str(cfg['主页url']).trim();
  if (home) return publicHttpUrl(home);
  for (const key of ['分类url', '搜索url'] as const) {
    const raw = str(cfg[key]).trim();
    if (raw) return new URL(publicHttpUrl(sanitizeTemplateUrl(raw)).origin);
  }
  return publicHttpUrl(rule.origin);
}

function resolveCategoryId(cfg: Record<string, unknown>, category?: string): string {
  const pairs = str(cfg['分类'])
    .split('#')
    .map((entry) => {
      const sep = entry.indexOf('$');
      return sep > 0 ? { name: entry.slice(0, sep).trim(), id: entry.slice(sep + 1).trim() } : null;
    })
    .filter((x): x is { name: string; id: string } => Boolean(x && x.id));
  if (!category) return pairs[0]?.id ?? '1';
  if (category === 'animation') {
    const matched = pairs.find((p) => /动漫|动画|番剧/.test(p.name));
    return matched?.id ?? '3';
  }
  return category;
}

function buildXbpqCategoryUrl(cfg: Record<string, unknown>, category: string, page: number): string {
  const raw = str(cfg['分类url']).trim();
  if (!raw) return str(cfg['主页url']).trim();
  const baseTpl = raw.split(';;')[0]!.trim();
  const bracket = /\[([^\]]+)\]/.exec(baseTpl);
  let tpl = baseTpl.replace(/\[[^\]]*\]/g, '').trim();
  if (page === 1 && bracket?.[1] && /^(?:https?:\/\/|\/)/i.test(bracket[1].trim())) {
    tpl = bracket[1].trim();
  }
  return tpl
    .replace(/\{cateId\}/g, encodeURIComponent(category))
    .replace(/\{catePg\}/g, String(page))
    .replace(/\{(?:area|by|class|lang|letter|year)\}/g, '');
}

function parseXbpqCards(
  html: string,
  cfg: Record<string, unknown>,
  pageUrl: URL,
  isSearch: boolean,
): TvObject[] {
  const arrayRule = str((isSearch && cfg['搜索数组']) || cfg['数组']);
  const titleRule = str((isSearch && cfg['搜索标题']) || cfg['标题']) || 'title="&&"||alt="&&"||>&&</a>';
  const linkRule = str((isSearch && cfg['搜索链接']) || cfg['链接']) || 'href="&&"';
  const picRule = str((isSearch && cfg['搜索图片']) || cfg['图片']) || 'data-original="&&"||data-src="&&"||src="&&"';
  const remarkRule = str((isSearch && cfg['搜索副标题']) || cfg['副标题']);
  const linkPrefix = str((isSearch && cfg['搜索链接前缀']) || cfg['链接前缀']);
  const linkSuffix = str((isSearch && cfg['搜索链接后缀']) || cfg['链接后缀']);
  const picPrefix = str((isSearch && cfg['搜索图片前缀']) || cfg['图片前缀']);

  const blocks = arrayRule ? splitBetween(html, arrayRule) : [];
  const list: TvObject[] = [];
  const seen = new Set<string>();
  for (const block of blocks) {
    if (list.length >= 100) break;
    const rawLink = decodeRawAttr(extractFirst(block, linkRule));
    const title = decodeHtml(extractFirst(block, titleRule));
    if (!rawLink || !title) continue;
    let vodId: string;
    try {
      vodId = publicHttpUrl(linkPrefix + rawLink + linkSuffix, pageUrl).href;
    } catch {
      continue;
    }
    if (seen.has(vodId)) continue;
    seen.add(vodId);
    const rawPic = decodeRawAttr(extractFirst(block, picRule));
    let vodPic = '';
    if (rawPic) {
      try {
        vodPic = publicHttpUrl(picPrefix + rawPic, pageUrl).href;
      } catch {}
    }
    const vodRemarks = remarkRule ? decodeHtml(extractFirst(block, remarkRule)) : '';
    list.push({
      vod_id: vodId,
      vod_name: title,
      vod_pic: vodPic,
      vod_remarks: vodRemarks,
    });
  }
  return list;
}

export async function xbpqDiscover(
  rule: TvRule,
  category?: string,
  options: TvFetchOptions = {},
): Promise<TvObject> {
  const cfg = getXbpqConfig(rule);
  const page = options.page ?? 1;
  const cateId = resolveCategoryId(cfg, category);
  const targetUrl = buildXbpqCategoryUrl(cfg, cateId, page);
  const headers = parseRuleHeaders(cfg['请求头']);
  const { text, url } = await fetchPublicText(targetUrl, options, headers, xbpqBaseUrl(rule, cfg));
  const list = parseXbpqCards(text, cfg, url, false);
  return { page, pagecount: list.length ? page + 1 : page, list };
}

export async function xbpqSearch(
  rule: TvRule,
  query: string,
  options: TvFetchOptions = {},
): Promise<TvObject> {
  const cfg = getXbpqConfig(rule);
  const page = options.page ?? 1;
  const rawSearch = str(cfg['搜索url']).trim();
  if (!rawSearch) return { page, pagecount: 1, list: [] };
  const headers = parseRuleHeaders(cfg['请求头']);
  const base = xbpqBaseUrl(rule, cfg);
  let targetUrl = rawSearch.split(';;')[0]!;
  let payload: { method: 'POST'; body: Buffer } | undefined;
  const postIdx = targetUrl.indexOf(';post;');
  if (postIdx >= 0) {
    const formBody = targetUrl
      .slice(postIdx + 6)
      .replace(/\{wd\}/g, encodeURIComponent(query))
      .replace(/\{pg\}/g, String(page));
    targetUrl = targetUrl.slice(0, postIdx);
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    payload = { method: 'POST', body: Buffer.from(formBody, 'utf8') };
  }
  targetUrl = targetUrl.replace(/\{wd\}/g, encodeURIComponent(query)).replace(/\{pg\}/g, String(page));
  const { text, url } = await fetchPublicText(targetUrl, options, headers, base, payload);

  // Support MacCMS suggest JSON search endpoints configured in XBPQ rules.
  if (text.trimStart().startsWith('{')) {
    try {
      const doc = record(JSON.parse(text));
      const rows = arr(doc.list);
      if (rows.length) {
        const prefix = str(cfg['搜索链接前缀'] || cfg['链接前缀']);
        const suffix = str(cfg['搜索链接后缀'] || cfg['链接后缀']);
        const list = rows.slice(0, 100).flatMap((row) => {
          const id = str(row.vod_id || row.id);
          const name = str(row.vod_name || row.name);
          if (!id || !name) return [];
          const link = prefix || suffix ? prefix + id + suffix : id;
          return [
            {
              vod_id: link,
              vod_name: name,
              vod_pic: str(row.vod_pic || row.pic),
              vod_remarks: str(row.vod_remarks || row.note),
            },
          ];
        });
        return { page, pagecount: Number(doc.pagecount || page), list };
      }
    } catch {}
  }

  const list = parseXbpqCards(text, cfg, url, true);
  return { page, pagecount: list.length ? page + 1 : page, list };
}

export async function xbpqEpisodes(
  rule: TvRule,
  id: string,
  options: TvFetchOptions = {},
): Promise<TvObject> {
  const cfg = getXbpqConfig(rule);
  const base = xbpqBaseUrl(rule, cfg);
  const headers = parseRuleHeaders(cfg['请求头']);
  const { text, url } = await fetchPublicText(id, options, headers, base);

  const titleRule = str(cfg['影片标题']);
  const vodName =
    decodeHtml(
      (titleRule && extractFirst(text, titleRule)) ||
        extractFirst(text, '<h1&&</h1>').replace(/^[^>]*>/, '') ||
        extractFirst(text, '<title>&&</title>'),
    ) || rule.name;

  const lineArrayRule = str(cfg['线路数组']);
  const lineTitleRule = str(cfg['线路标题']) || '>&&<';
  const lineNames = lineArrayRule
    ? splitBetween(text, lineArrayRule).map((block, i) => decodeHtml(extractFirst(block, lineTitleRule)) || `线路${i + 1}`)
    : [];

  const playArrayRule = str(cfg['播放数组']);
  const playListRule = str(cfg['播放列表']) || '<a&&/a>';
  const playTitleRule = str(cfg['播放标题']) || '>&&<';
  const playLinkRule = str(cfg['播放链接']) || 'href="&&"';
  const playLinkPrefix = str(cfg['播放链接前缀']);
  const playLinkSuffix = str(cfg['播放链接后缀']);

  const playGroups = playArrayRule ? splitBetween(text, playArrayRule) : [text];
  const flags: string[] = [];
  const urls: string[] = [];

  playGroups.forEach((group, idx) => {
    const items = splitBetween(group, playListRule);
    const episodes: string[] = [];
    for (const item of items) {
      const rawHref = decodeRawAttr(extractFirst(item, playLinkRule));
      if (!rawHref) continue;
      let href: string;
      try {
        href = publicHttpUrl(playLinkPrefix + rawHref + playLinkSuffix, url).href;
      } catch {
        continue;
      }
      const epTitle = decodeHtml(extractFirst(item, playTitleRule)) || `第${episodes.length + 1}集`;
      episodes.push(`${epTitle.replace(/[$#]/g, '')}$${href}`);
    }
    if (episodes.length) {
      flags.push(lineNames[idx] || `线路${flags.length + 1}`);
      urls.push(episodes.join('#'));
    }
  });

  return {
    list: [
      {
        vod_id: url.href,
        vod_name: vodName,
        vod_play_from: flags.join('$$$'),
        vod_play_url: urls.join('$$$'),
      },
    ],
  };
}

function extractPlayerAaaaUrl(html: string): string | null {
  const marker = 'player_aaaa=';
  const idx = html.indexOf(marker);
  if (idx < 0) return null;
  const start = html.indexOf('{', idx + marker.length);
  if (start < 0) return null;
  const end = html.indexOf('</script>', start);
  const slice = html.slice(start, end > start ? end : start + 4096).trim().replace(/;\s*$/, '');
  try {
    const data = record(JSON.parse(slice));
    let raw = str(data.url).trim();
    if (!raw) return null;
    const encrypt = Number(data.encrypt || 0);
    if (encrypt === 1) raw = decodeURIComponent(raw);
    else if (encrypt === 2) raw = decodeURIComponent(Buffer.from(raw, 'base64').toString('utf8'));
    return raw.trim() || null;
  } catch {
    return null;
  }
}

export async function xbpqPlay(
  rule: TvRule,
  _flag: string,
  id: string,
  options: TvFetchOptions = {},
): Promise<TvObject> {
  const cfg = getXbpqConfig(rule);
  const base = xbpqBaseUrl(rule, cfg);
  const playUrl = publicHttpUrl(id, base);
  const header = parseRuleHeaders(cfg['请求头']);
  const noSniff = str(cfg['免嗅']).trim() === '1';

  if (DIRECT_MEDIA_RE.test(playUrl.pathname) || DIRECT_MEDIA_RE.test(playUrl.href)) {
    return { parse: 0, url: playUrl.href, header };
  }

  const jumpRule = str(cfg['跳转播放链接']).trim();
  const { text, url } = await fetchPublicText(playUrl.href, options, header, base);
  let extracted = jumpRule ? decodeRawAttr(extractFirst(text, jumpRule)) : '';
  if (!extracted) extracted = extractPlayerAaaaUrl(text) ?? '';

  if (extracted) {
    try {
      const resolved = publicHttpUrl(extracted, url);
      const isDirect = DIRECT_MEDIA_RE.test(resolved.pathname) || DIRECT_MEDIA_RE.test(resolved.href);
      return { parse: isDirect || noSniff ? 0 : 1, url: resolved.href, header };
    } catch {}
  }

  return { parse: 1, url: playUrl.href, header };
}

function appYsBase(rule: TvRule): URL {
  const raw = str(rule.appYsBaseUrl || rule.api || rule.origin).trim();
  if (!raw) throw badRequest('AppYsV2 接口地址无效', 'TV_SOURCE_FORMAT');
  return publicHttpUrl(raw);
}

function appYsEndpoint(base: URL, path: string, params?: Record<string, string>): string {
  const prefix = base.href.replace(/\/+$/, '');
  const url = publicHttpUrl(`${prefix}/${path.replace(/^\/+/, '')}`);
  if (params) {
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  }
  return url.href;
}

function normalizeAppYsList(doc: TvObject, fallbackPage: number): TvObject {
  const data = record(doc.data);
  const rows = arr(doc.list).length ? arr(doc.list) : arr(data.list);
  const list = rows.slice(0, 100).flatMap((item) => {
    const vodId = str(item.vod_id ?? item.id);
    const vodName = str(item.vod_name ?? item.name);
    if (!vodId || !vodName) return [];
    return [
      {
        vod_id: vodId,
        vod_name: vodName,
        vod_pic: str(item.vod_pic ?? item.pic),
        vod_remarks: str(item.vod_remarks ?? item.remarks),
      },
    ];
  });
  const page = Number(doc.page ?? data.page ?? fallbackPage) || fallbackPage;
  const pagecount = Number(doc.pagecount ?? data.pagecount ?? (list.length ? page + 1 : page)) || page;
  return { page, pagecount, list };
}

async function fetchAppYsJson(url: string, options: TvFetchOptions): Promise<TvObject> {
  const { text } = await fetchPublicText(url, options);
  try {
    return record(JSON.parse(text));
  } catch {
    throw badRequest('来源返回的不是有效的 AppYsV2 JSON 数据', 'TV_SOURCE_FORMAT');
  }
}

export async function appYsV2Discover(
  rule: TvRule,
  category?: string,
  options: TvFetchOptions = {},
): Promise<TvObject> {
  const base = appYsBase(rule);
  const page = options.page ?? 1;
  let tid = category?.trim() ?? '';
  if (!tid || tid === 'animation') {
    try {
      const nav = await fetchAppYsJson(appYsEndpoint(base, 'nav'), options);
      const navList = arr(nav.list).length ? arr(nav.list) : arr(record(nav.data).list);
      if (tid === 'animation') {
        const matched = navList.find((c) => /动漫|动画|番剧/.test(str(c.type_name)));
        tid = str(matched?.type_id) || '4';
      } else {
        tid = str(navList[0]?.type_id) || '1';
      }
    } catch {
      tid = tid === 'animation' ? '4' : '1';
    }
  }
  const doc = await fetchAppYsJson(appYsEndpoint(base, 'video', { tid, pg: String(page) }), options);
  return normalizeAppYsList(doc, page);
}

export async function appYsV2Search(
  rule: TvRule,
  query: string,
  options: TvFetchOptions = {},
): Promise<TvObject> {
  const base = appYsBase(rule);
  const page = options.page ?? 1;
  const doc = await fetchAppYsJson(appYsEndpoint(base, 'search', { text: query, pg: String(page) }), options);
  return normalizeAppYsList(doc, page);
}

export async function appYsV2Episodes(
  rule: TvRule,
  id: string,
  options: TvFetchOptions = {},
): Promise<TvObject> {
  const base = appYsBase(rule);
  const doc = await fetchAppYsJson(appYsEndpoint(base, 'video_detail', { id }), options);
  const data = Object.keys(record(doc.data)).length ? record(doc.data) : doc;
  const players = arr(data.vod_url_with_player);
  const vodPlayFrom = players.length
    ? players.map((p, i) => str(p.name || p.code) || `线路${i + 1}`).join('$$$')
    : str(data.vod_play_from);
  const vodPlayUrl = players.length ? players.map((p) => str(p.url)).join('$$$') : str(data.vod_play_url);
  return {
    list: [
      {
        vod_id: str(data.vod_id ?? id),
        vod_name: str(data.vod_name) || rule.name,
        vod_pic: str(data.vod_pic),
        vod_content: str(data.vod_content),
        vod_play_from: vodPlayFrom,
        vod_play_url: vodPlayUrl,
      },
    ],
  };
}

export async function appYsV2Play(
  rule: TvRule,
  _flag: string,
  id: string,
  _options: TvFetchOptions = {},
): Promise<TvObject> {
  const base = appYsBase(rule);
  const url = publicHttpUrl(id, base);
  const isDirect = DIRECT_MEDIA_RE.test(url.pathname) || DIRECT_MEDIA_RE.test(url.href);
  return { parse: isDirect ? 0 : 1, url: url.href };
}
