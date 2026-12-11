import { createDecipheriv, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { readdir, stat, unlink } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { badRequest } from '../lib/errors.ts';
import { openPublicHttp, publicHttpUrl, readPublicBytes } from '../sources/public-http.ts';
import { parseXbpqRule, xbpqOrigin } from './xbpq.ts';

const require = createRequire(import.meta.url);
const aliases: Record<string, string> = require('./vendor/adapter-map.json');
const { FTY_ADAPTERS, extractFty } = require('./vendor/drpy-fty-extractor.cjs');
const { WEX_ADAPTERS, VOD_WEX_ADAPTERS, extractWex } = require('./vendor/drpy-wex-extractor.cjs');
const { extractKnownPlugin } = require('./vendor/drpy-guard-extractor.cjs');
const vodFty = new Set([
  'jpys-v1',
  'jpj-v1',
  'nmyswv-v1',
  'hmys-v1',
  'app99-v1',
  'appsx-v1',
  'newcz-v1',
  'libvio-v1',
  'ygp-v1',
  'jumitv-v1',
]);
const nonVod = /pan|panso|seedhub|szps|kkss|uuss|tingshu|yueting|qingting|kuwo|kanqiu|sport|wwe|live/;
const nonVodApi = /^csp_(?:(?:push|alist|kongbai|webdav|localfile|market)|.*(?:config|live|push|alist|webdav)|(?!.*japan).*pan)/i;
const NON_VOD_REASON = '网盘、配置、推送或专用直播规则，不参与网页点播';
export type TvObject = Record<string, any>;
export const record = (value: unknown): TvObject =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as TvObject) : {};
export interface TvRule {
  id: string;
  name: string;
  type: 'cms-json' | 'cms-xml' | 'drpy' | 'xbpq' | 'appysv2' | 'unsupported';
  category?: 'supported' | 'non-vod' | 'unsupported';
  origin: string;
  api?: string;
  adapter?: string;
  manifest?: TvObject;
  xbpqConfig?: Record<string, unknown>;
  appYsBaseUrl?: string;
  reason?: string;
  searchable?: boolean;
}

function extractAppYsBaseUrl(rawExt: unknown): string | undefined {
  let candidate = '';
  if (typeof rawExt === 'string') {
    const trimmed = rawExt.trim();
    if (trimmed.startsWith('{')) {
      const obj = record(JSON.parse(stripComments(trimmed)));
      candidate = typeof obj.url === 'string' ? obj.url : typeof obj.api === 'string' ? obj.api : '';
    } else {
      candidate = trimmed;
    }
  } else if (rawExt && typeof rawExt === 'object' && !Array.isArray(rawExt)) {
    const obj = record(rawExt);
    candidate = typeof obj.url === 'string' ? obj.url : typeof obj.api === 'string' ? obj.api : '';
  }
  candidate = candidate.trim();
  if (!/^https?:\/\//i.test(candidate)) return undefined;
  return publicHttpUrl(candidate).href;
}
export interface TvLiveSource {
  id: string;
  name: string;
  url: string;
  ua?: string;
}
export interface TvParse {
  name: string;
  url: string;
}
export interface TvCatalog {
  rules: TvRule[];
  lives: TvLiveSource[];
  parses?: TvParse[];
  errors: { url: string; message: string }[];
  configCount: number;
}

function stripComments(text: string): string {
  let out = '',
    quote = false,
    escape = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!,
      n = text[i + 1];
    if (quote) {
      out += c;
      if (escape) escape = false;
      else if (c === '\\') escape = true;
      else if (c === '"') quote = false;
      continue;
    }
    if (c === '"') {
      quote = true;
      out += c;
      continue;
    }
    if (c === '/' && n === '/') {
      while (i < text.length && text[i] !== '\n') i++;
      out += '\n';
      continue;
    }
    if (c === '/' && n === '*') {
      i += 2;
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++;
      i++;
      continue;
    }
    if (c === ',' && /^[\s]*[}\]]/.test(text.slice(i + 1))) continue;
    out += c;
  }
  return out;
}
export function unwrapTvImage(bytes: Buffer): Buffer {
  const match = /[A-Za-z0-9]{8}\*\*([A-Za-z0-9+/=\r\n]+)/.exec(bytes.toString('latin1'));
  return match ? Buffer.from(match[1]!.replace(/\s/g, ''), 'base64') : bytes;
}
export function decodeTvConfig(bytes: Buffer): TvObject {
  let text = unwrapTvImage(bytes)
    .toString('utf8')
    .replace(/^\uFEFF/, '')
    .trim();
  if (/^[a-f0-9]{32}$/i.test(text))
    throw badRequest('这是 MD5 校验值，不是 TVBox 配置；请提供配置 JSON 地址', 'TV_CONFIG_CHECKSUM');
  if (text.startsWith('2423')) {
    const end = text.indexOf('2324', 4);
    if (end < 4 || text.length < 58 || !/^[a-f0-9]+$/i.test(text)) throw badRequest('TVBox 配置包装无效');
    const key = Buffer.from(text.slice(4, end), 'hex').toString('utf8').toLowerCase().padEnd(16, '0');
    const iv = Buffer.from(text.slice(-26), 'hex').toString('utf8').toLowerCase().padEnd(16, '0');
    if (Buffer.byteLength(key) !== 16 || Buffer.byteLength(iv) !== 16) throw badRequest('TVBox 配置密钥格式不支持');
    try {
      const d = createDecipheriv('aes-128-cbc', Buffer.from(key), Buffer.from(iv));
      text = Buffer.concat([d.update(Buffer.from(text.slice(end + 4, -26), 'hex')), d.final()]).toString('utf8');
    } catch {
      throw badRequest('TVBox 配置解码失败', 'TV_CONFIG_FORMAT');
    }
  }
  let value: unknown;
  try {
    value = JSON.parse(stripComments(text));
  } catch {
    throw badRequest('无法识别此配置：支持 JSON、图片 Base64 和 2423 包装，不执行 JS 文件', 'TV_CONFIG_FORMAT');
  }
  const doc = record(value);
  if (!Array.isArray(doc.sites) && !Array.isArray(doc.lives) && !Array.isArray(doc.urls))
    throw badRequest('配置没有点播或直播来源', 'TV_CONFIG_FORMAT');
  return doc;
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex').slice(0, 24);

const CATALOG_TTL_MS = 60 * 60_000;

export async function pruneTvDiskCache(dir: string, prefix: string, limit: number): Promise<void> {
  try {
      const names = (await readdir(dir)).filter((n) => n.startsWith(prefix) && n.endsWith('.json'));
      if (names.length <= limit) return;
      const entries = await Promise.all(
        names.map(async (name) => {
          const file = join(dir, name);
          try {
            return { file, mtimeMs: (await stat(file)).mtimeMs };
          } catch {
            return undefined;
          }
        }),
      );
      const stale = entries
        .filter((x): x is { file: string; mtimeMs: number } => !!x)
        .sort((a, b) => b.mtimeMs - a.mtimeMs)
        .slice(limit);
      await Promise.all(stale.map((x) => unlink(x.file).catch(() => {})));
  } catch {}
}

export function createTvCatalog(
  open = openPublicHttp,
  cacheDir = process.env.DATA_DIR ? join(process.env.DATA_DIR, 'tv-cache') : undefined,
) {
  const cached = new Map<string, { expires: number; value: TvCatalog; refreshing?: Promise<void> }>();
  const inflight = new Map<string, Promise<TvCatalog>>();
  const setCached = (key: string, entry: { expires: number; value: TvCatalog; refreshing?: Promise<void> }) => {
    if (cached.has(key)) cached.delete(key);
    else if (cached.size >= 4) cached.delete(cached.keys().next().value!);
    cached.set(key, entry);
  };
  function readDisk(key: string): { expires: number; value: TvCatalog; refreshing?: Promise<void> } | undefined {
    if (!cacheDir) return undefined;
    try {
      const file = join(cacheDir, 'catalog-' + digest(key) + '.json');
      const saved = JSON.parse(readFileSync(file, 'utf8')) as { savedAt?: number; value?: TvCatalog };
      if (!saved.value || !Array.isArray(saved.value.rules)) return undefined;
      return { value: saved.value, expires: (saved.savedAt || 0) + CATALOG_TTL_MS };
    } catch {
      return undefined;
    }
  }
  function writeDisk(key: string, value: TvCatalog): void {
    if (!cacheDir) return;
    try {
      mkdirSync(cacheDir, { recursive: true });
      const file = join(cacheDir, 'catalog-' + digest(key) + '.json');
      const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
      writeFileSync(tmp, JSON.stringify({ savedAt: Date.now(), value }));
      renameSync(tmp, file);
      pruneTvDiskCache(cacheDir, 'catalog-', 8);
    } catch {}
  }
  async function download(
    raw: string,
    signal: AbortSignal,
    limit = 4 * 1024 * 1024,
    opts?: { rejectMedia?: boolean; timeoutMs?: number },
  ): Promise<{ bytes: Buffer; url: URL }> {
    if (/\.md5(?:[?#]|$)/i.test(raw)) throw badRequest('这是校验地址，不是配置地址', 'TV_CONFIG_CHECKSUM');
    const { response, url } = await open(
      publicHttpUrl(raw),
      { 'User-Agent': 'okhttp/4.12.0', 'accept-encoding': 'gzip, deflate' },
      AbortSignal.any([signal, AbortSignal.timeout(opts?.timeoutMs ?? 10000)]),
    );
    const mime = String(response.headers['content-type'] ?? '');
    if (
      response.statusCode !== 200 ||
      (opts?.rejectMedia && (/^(?:video|audio)\//i.test(mime) || /mpegurl|octet-stream/i.test(mime)))
    ) {
      response.destroy();
      throw badRequest('配置或规则文件暂时无法访问', 'TV_CONFIG_UNAVAILABLE');
    }
    return { bytes: await readPublicBytes(response, limit), url };
  }
  async function buildCatalog(urls: string[], signal: AbortSignal): Promise<TvCatalog> {
    const catalog: TvCatalog = { rules: [], lives: [], parses: [], errors: [], configCount: 0 };
    const started = Date.now();
    let programBytes = 0;
    const seen = new Set<string>(),
      jars = new Map<string, Promise<Buffer>>(),
      visited = new Set<string>();
    async function jar(raw: string, base: URL): Promise<Buffer> {
      const [address, , expected] = raw.split(';');
      const url = publicHttpUrl(address!, base).href;
      let pending = jars.get(url);
      if (!pending) {
        pending = download(url, signal, 16 * 1024 * 1024).then((result) => unwrapTvImage(result.bytes));
        jars.set(url, pending);
      }
      const bytes = await pending;
      if (
        expected &&
        /^[a-f0-9]{32}$/i.test(expected) &&
        createHash('md5').update(bytes).digest('hex').toLowerCase() !== expected.toLowerCase()
      )
        throw Error('规则文件校验不匹配');
      return bytes;
    }
    async function config(raw: string, depth = 0): Promise<void> {
      const url = publicHttpUrl(raw);
      if (visited.has(url.href) || visited.size >= 32 || depth > 2) return;
      visited.add(url.href);
      try {
        const result = await download(url.href, signal),
          doc = decodeTvConfig(result.bytes);
        catalog.configCount++;
        for (const item of Array.isArray(doc.urls) ? doc.urls.slice(0, 10) : [])
          if (typeof item.url === 'string') await config(publicHttpUrl(item.url, result.url).href, depth + 1);
        for (const live of Array.isArray(doc.lives) ? doc.lives.slice(0, 40) : []) {
          if (typeof live.url !== 'string') continue;
          try {
            const address = publicHttpUrl(live.url, result.url).href;
            const rawUa = typeof live.ua === 'string' ? live.ua.trim() : '';
            const ua = rawUa && rawUa.length <= 512 && !/[\r\n\0]/.test(rawUa) ? rawUa : undefined;
            if (!catalog.lives.some((x) => x.url === address))
              catalog.lives.push({
                id: 'config-' + digest(address),
                name: String(live.name || '配置直播').slice(0, 100),
                url: address,
                ...(ua ? { ua } : {}),
              });
          } catch {}
        }
        // Import TVBox type:1 JSON parsers (metadata-only, zero media proxying).
        for (const parse of Array.isArray(doc.parses) ? doc.parses.slice(0, 24) : []) {
          if ((catalog.parses?.length ?? 0) >= 12) break;
          if (Number(parse?.type) !== 1 || typeof parse?.url !== 'string') continue;
          try {
            const parseUrl = publicHttpUrl(parse.url.trim(), result.url).href;
            if (!catalog.parses!.some((x) => x.url === parseUrl)) {
              catalog.parses!.push({
                name: String(parse.name || '解析').slice(0, 60),
                url: parseUrl,
              });
            }
          } catch {}
        }
        for (const site of Array.isArray(doc.sites) ? doc.sites.slice(0, 500) : []) {
          if (catalog.rules.length >= 1000 || signal.aborted || Date.now() - started > 40000) break;
          const api = String(site.api || ''),
            ext = typeof site.ext === 'string' ? site.ext : JSON.stringify(site.ext ?? {});
          const signature = JSON.stringify([api, ext, site.jar || doc.spider || doc.jar]);
          if (seen.has(signature)) continue;
          seen.add(signature);
          const searchable = site.searchable !== 0 && site.searchable !== '0' && site.searchable !== false;
          const rule: TvRule = {
            id: 'rule-' + digest(signature),
            name: String(site.name || site.key || '未命名来源')
              .replace(/[\u0000-\u001f]/g, '')
              .slice(0, 160),
            type: 'unsupported',
            category: 'unsupported',
            origin: result.url.origin,
            searchable,
          };
          const apiLower = api.trim().toLowerCase();
          if ([0, 1].includes(Number(site.type)) && /^https?:\/\//i.test(api)) {
            try {
              rule.api = publicHttpUrl(api, result.url).href;
              rule.origin = new URL(rule.api).origin;
              rule.type = Number(site.type) === 0 ? 'cms-xml' : 'cms-json';
              rule.category = 'supported';
            } catch {
              rule.category = 'unsupported';
              rule.reason = '接口地址不支持网页';
            }
          } else if (apiLower === 'csp_xbpq') {
            try {
              let xbpqRaw: unknown = {};
              if (site.ext && typeof site.ext === 'object' && !Array.isArray(site.ext)) {
                xbpqRaw = site.ext;
              } else if (typeof site.ext === 'string') {
                const trimmed = site.ext.trim();
                if (
                  trimmed &&
                  !trimmed.startsWith('{') &&
                  (/^https?:\/\//i.test(trimmed) || /\.json(?:[?#]|$)/i.test(trimmed) || /^(?:\.\.?\/|\/)/.test(trimmed))
                ) {
                  const extUrl = publicHttpUrl(trimmed, result.url).href;
                  const extRes = await download(extUrl, signal, 512 * 1024, { rejectMedia: true, timeoutMs: 5000 });
                  xbpqRaw = JSON.parse(stripComments(extRes.bytes.toString('utf8').replace(/^\uFEFF/, '')));
                } else if (trimmed) {
                  xbpqRaw = JSON.parse(stripComments(trimmed));
                }
              }
              const parsed = parseXbpqRule(xbpqRaw);
              if (!parsed) {
                rule.category = 'unsupported';
                rule.reason = 'XBPQ 规则缺少有效公开地址';
              } else {
                rule.type = 'xbpq';
                rule.category = 'supported';
                rule.origin = xbpqOrigin(parsed);
                rule.xbpqConfig = parsed;
              }
            } catch {
              rule.category = 'unsupported';
              rule.reason = 'XBPQ 规则配置不可访问或格式无效';
            }
          } else if (apiLower === 'csp_appysv2') {
            try {
              const baseUrl = extractAppYsBaseUrl(site.ext);
              if (!baseUrl) {
                rule.category = 'unsupported';
                rule.reason = 'AppYsV2 规则缺少有效公开接口地址';
              } else {
                rule.type = 'appysv2';
                rule.category = 'supported';
                rule.appYsBaseUrl = baseUrl;
                rule.origin = new URL(baseUrl).origin;
              }
            } catch {
              rule.category = 'unsupported';
              rule.reason = 'AppYsV2 规则缺少有效公开接口地址';
            }
          } else {
            const adapter = aliases[apiLower];
            rule.adapter = adapter;
            if (!adapter) {
              if (nonVodApi.test(api.trim())) {
                rule.category = 'non-vod';
                rule.reason = NON_VOD_REASON;
              } else {
                rule.category = 'unsupported';
                rule.reason = /\.js(?:[?#]|$)/i.test(api)
                  ? 'JS 依赖播放器专用运行时，尚未适配'
                  : '安卓爬虫尚未移植到 Web';
              }
            } else if (
              nonVod.test(adapter) ||
              (WEX_ADAPTERS.includes(adapter) && !VOD_WEX_ADAPTERS.includes(adapter)) ||
              (FTY_ADAPTERS.includes(adapter) && !vodFty.has(adapter))
            ) {
              rule.category = 'non-vod';
              rule.reason = NON_VOD_REASON;
            } else
              try {
                const bytes = await jar(String(site.jar || doc.spider || doc.jar || ''), result.url);
                let cfg: TvObject, factory: string;
                if (WEX_ADAPTERS.includes(adapter)) {
                  cfg = extractWex(bytes, adapter, ext);
                  factory = 'drpy-wex-vod-adapter.cjs';
                } else if (FTY_ADAPTERS.includes(adapter)) {
                  cfg = extractFty(bytes, adapter, ext);
                  factory = 'drpy-fty-vod-adapter.cjs';
                } else {
                  if (adapter === 't4-v1') cfg = require('./vendor/drpy-t4-extractor.cjs').extractT4(bytes, ext);
                  else if (adapter === 'apptt-v1')
                    cfg = require('./vendor/drpy-apptt-extractor.cjs').extractAppTT(bytes, ext);
                  else if (adapter === 'fy-v1') cfg = require('./vendor/drpy-fy-extractor.cjs').extractFy(bytes);
                  else cfg = extractKnownPlugin(bytes, adapter);
                  factory = 'drpy-' + adapter.replace('-v1', '') + '-adapter.cjs';
                }
                const program = require('./vendor/' + factory)(cfg);
                const programSize = Buffer.byteLength(program);
                if (programSize > 2 * 1024 * 1024 || programBytes + programSize > 24 * 1024 * 1024)
                  throw Error('规则体积达到限制');
                programBytes += programSize;
                rule.origin = publicHttpUrl(String(cfg.origin)).href;
                rule.type = 'drpy';
                rule.category = 'supported';
                rule.manifest = {
                  kind: 'drpy',
                  version: 1,
                  runtime: 'drpy2-ca23ffdb-1',
                  sourceId: createHash('sha256').update(rule.id).digest('hex'),
                  origin: rule.origin,
                  rule: program,
                  headers: {},
                  requestTimeoutMs: 8000,
                };
              } catch {
                rule.category = 'unsupported';
                rule.reason = '规则版本不兼容或规则文件不可访问，暂不能使用';
              }
          }
          catalog.rules.push(rule);
        }
      } catch (error) {
        catalog.errors.push({ url: url.href, message: error instanceof Error ? error.message : '配置不可访问' });
      }
    }
    for (let index = 0; index < Math.min(urls.length, 32); index += 2) {
      if (signal.aborted || Date.now() - started > 40000) break;
      await Promise.all(urls.slice(index, index + 2).map((url) => config(url)));
    }
    return catalog;
  }
  return async function loadTvCatalog(
    urls: string[],
    signal: AbortSignal,
    options?: { forceRefresh?: boolean },
  ): Promise<TvCatalog> {
    if (!urls.length) return { rules: [], lives: [], errors: [], configCount: 0 };
    const key = JSON.stringify(urls);
    const prev = cached.get(key) ?? readDisk(key);
    if (!options?.forceRefresh) {
      if (prev && !cached.has(key)) setCached(key, prev);
      if (prev) {
        if (prev.expires <= Date.now() && !prev.refreshing) {
          const current = prev;
          current.refreshing = buildCatalog(urls, AbortSignal.timeout(45_000))
            .then((fresh) => {
              if (fresh.configCount || !current.value.configCount) {
                setCached(key, { expires: Date.now() + CATALOG_TTL_MS, value: fresh });
                writeDisk(key, fresh);
              } else {
                current.expires = Date.now() + 10 * 60_000;
                delete current.refreshing;
              }
            })
            .catch(() => {
              current.expires = Date.now() + 10 * 60_000;
              delete current.refreshing;
            });
        }
        return prev.value;
      }
      const pending = inflight.get(key);
      if (pending) return pending;
    }
    const req = buildCatalog(urls, signal)
      .then((catalog) => {
        if (catalog.configCount || !prev?.value.configCount) {
          setCached(key, { expires: Date.now() + CATALOG_TTL_MS, value: catalog });
          writeDisk(key, catalog);
          return catalog;
        }
        return prev.value;
      })
      .finally(() => {
        if (inflight.get(key) === req) inflight.delete(key);
      });
    inflight.set(key, req);
    return req;
  };
}
