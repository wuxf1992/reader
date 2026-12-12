// Protocol ports adapted from MarcoMovie, Copyright (C) 2026 Pilipala, GPL-3.0-only.
// Pinned source and license: docs/tv-sources.md. Only metadata is fetched here.
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { parseDocument, DomUtils } from 'htmlparser2';
import type { Element, AnyNode } from 'domhandler';
import { AppError, badRequest } from '../lib/errors.ts';
import type { ExtensionForm, ExtensionPage } from './extensions.ts';
import type { SourceContext, SourceProvider } from './types.ts';
import { openPublicHttp, publicHttpUrl, readPublicText, upstreamError } from './public-http.ts';
import { createLiveTv } from './tv-live.ts';
import { createTvCatalog, type TvCatalog, type TvRule } from '../tv/config.ts';
import { tvRulePage } from '../tv/pages.ts';
import type { runTvRule } from '../tv/runtime.ts';

const sites = {
  bttwoo: { name: '比特', origin: 'https://www.bttwo.life' },
  wencai: { name: '文采', origin: 'https://www.sizhengxt.com' },
} as const;
type Site = keyof typeof sites;
const agent =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Safari/537.36';
type Card = { id: string; title: string; description?: string; poster?: string };
function safePoster(raw: string, base?: URL): string | undefined {
  const value = raw.trim();
  if (!value || value.length > 2048) return undefined;
  try {
    const parsed = publicHttpUrl(value, base);
    return parsed.href;
  } catch {
    return undefined;
  }
}
type Episode = { title: string; id: string; video?: string; userlink?: string };
type Detail = { title: string; episodes: Episode[] };
type Json = Record<string, any>;
const object = (x: unknown): Json => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Json) : {});
const text = (x: unknown): string => (typeof x === 'string' || typeof x === 'number' ? String(x) : '');
const list = (x: unknown): Json[] => (Array.isArray(x) ? x.map(object) : []);
function input(values: Record<string, unknown>, key: string, max = 2048): string {
  const value = values[key];
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw badRequest('无效的视频参数');
  return value.trim();
}
function siteId(value: unknown): Site {
  if (value !== 'bttwoo' && value !== 'wencai') throw badRequest('未知视频来源');
  return value;
}
function pageNumber(value: unknown): number {
  const n = Number(value ?? 1);
  if (!Number.isInteger(n) || n < 1 || n > 500) throw badRequest('无效页码');
  return n;
}
function form(id: string, title: string, values: Record<string, unknown>, submit: string): ExtensionForm {
  return { id, title, values, submit, fields: [] };
}
function nodes(root: AnyNode, tag: string, check: (el: Element) => boolean = () => true): Element[] {
  return DomUtils.findAll((el) => el.name === tag && check(el), [root]);
}
const content = (node?: AnyNode) => (node ? DomUtils.textContent(node).replace(/\s+/g, ' ').trim() : '');
const hasClass = (el: Element, name: string) => (el.attribs.class ?? '').split(/\s+/).includes(name);

export function createTvProvider(
  options: { open?: typeof openPublicHttp; runRule?: typeof runTvRule; loadCatalog?: ReturnType<typeof createTvCatalog> } = {},
): SourceProvider {
  const open = options.open ?? openPublicHttp;
  const runRule = options.runRule;
  const loadCatalog = options.loadCatalog ?? createTvCatalog(open);
  const configUrls = (ctx: SourceContext): string[] => {
    const config = object(ctx.instance.config);
    return Array.isArray(config.configUrls) ? config.configUrls.filter((x: unknown) => typeof x === 'string') : [];
  };
  const catalogFor = (ctx: SourceContext, forceRefresh = false): Promise<TvCatalog> =>
    loadCatalog(configUrls(ctx), ctx.signal, forceRefresh ? { forceRefresh: true } : undefined);
  const livePage = createLiveTv(open, async (ctx) => (await catalogFor(ctx)).lives);
  const ruleCooldown = new Map<string, number>();
  const COOLDOWN_MS = 5 * 60_000;
  async function get(
    ctx: SourceContext,
    site: Site,
    path: string,
    extra: Record<string, string> = {},
  ): Promise<string> {
    const base = new URL(sites[site].origin);
    const url = publicHttpUrl(path, base);
    if (
      url.origin !== base.origin ||
      (site === 'bttwoo' && !/^\/(?:$|search$|filter$|play\/[^/]+$|video\/play$)/.test(url.pathname)) ||
      (site === 'wencai' && !url.pathname.startsWith('/api/mw-movie/anonymous/'))
    )
      throw badRequest('无效的视频来源引用');
    const { response } = await open(
      url,
      {
        'user-agent': agent,
        referer: base.href,
        'accept-encoding': 'gzip, deflate',
        ...Object.fromEntries(Object.entries(extra).map(([key, value]) => [key.toLowerCase(), value])),
      },
      ctx.signal,
      base.origin,
    );
    const status = response.statusCode ?? 502;
    const mime = String(response.headers['content-type'] ?? '');
    if (/^(?:video|audio)\//i.test(mime) || /mpegurl|octet-stream/i.test(mime)) {
      response.destroy();
      throw upstreamError();
    }
    const body = await readPublicText(response);
    if (/(?:verify you are human|checking your browser|SafeLineChallenge|验证码不正确|人机验证)/i.test(body))
      throw new AppError(403, 'VERIFICATION_REQUIRED', '源站要求验证，请换一个来源');
    if (status < 200 || status >= 300) throw upstreamError();
    return body;
  }
  function json(body: string): Json {
    try {
      return object(JSON.parse(body));
    } catch {
      throw upstreamError();
    }
  }
  async function wc(ctx: SourceContext, path: string, params: Record<string, string>): Promise<any> {
    const keys = Object.keys(params)
      .filter((key) => params[key] !== '')
      .sort();
    const raw = keys.map((key) => key + '=' + params[key]).join('&');
    const t = String(Date.now());
    const md5 = createHash('md5')
      .update((raw ? raw + '&' : '') + 'key=cb808529bae6b6be45ecfab29a4889bc&t=' + t)
      .digest('hex');
    let device = await ctx.storage?.get('tv-device');
    if (typeof device !== 'string') {
      device = randomUUID();
      await ctx.storage?.set('tv-device', device);
    }
    const query = keys.map((key) => encodeURIComponent(key) + '=' + encodeURIComponent(params[key]!)).join('&');
    const doc = json(
      await get(ctx, 'wencai', '/api/mw-movie/anonymous/' + path + (query ? '?' + query : ''), {
        Accept: 'application/json, text/plain, */*',
        'client-type': '1',
        deviceId: String(device),
        t,
        sign: createHash('sha1').update(md5).digest('hex'),
      }),
    );
    return doc.data ?? doc;
  }
  function btCards(html: string, search: boolean): Card[] {
    const root = parseDocument(html);
    const seen = new Set<string>();
    return nodes(root, 'div', (el) =>
      search ? hasClass(el, 'group') && hasClass(el, 'relative') : 'data-vod-id' in el.attribs,
    )
      .flatMap((node) => {
        if (nodes(node, 'span').some((el) => content(el).includes('VIP'))) return [];
        const href = nodes(node, 'a', (el) => (el.attribs.href ?? '').includes('/play/'))[0]?.attribs.href;
        const img = nodes(node, 'img', (el) => hasClass(el, 'object-cover'))[0];
        const title = img?.attribs.alt;
        if (!href || !title) return [];
        const base = new URL(sites.bttwoo.origin);
        const url = publicHttpUrl(href, base);
        if (url.origin !== sites.bttwoo.origin || !/^\/play\/[^/]+$/.test(url.pathname) || seen.has(url.pathname))
          return [];
        seen.add(url.pathname);
        const poster = safePoster(img?.attribs['data-src'] || img?.attribs.src || '', base);
        return [{ id: url.pathname, title, ...(poster ? { poster } : {}) }];
      })
      .slice(0, 100);
  }
  const wcCards = (data: unknown): Card[] =>
    list(data)
      .flatMap((it) => {
        const id = text(it.vodId || it.id),
          title = text(it.vodName || it.title);
        if (!id || !title) return [];
        const poster = safePoster(text(it.vodPic || it.pic || it.poster), new URL(sites.wencai.origin));
        return [
          {
            id,
            title,
            description: text(it.vodVersion || it.vodRemarks || it.remarks),
            ...(poster ? { poster } : {}),
          },
        ];
      })
      .slice(0, 100);

  async function search(ctx: SourceContext, site: Site, query: string, page: number): Promise<Card[]> {
    if (site === 'bttwoo')
      return btCards(await get(ctx, site, '/search?q=' + encodeURIComponent(query) + '&page=' + page), true);
    const d = await wc(ctx, 'video/searchByWord', { keyword: query, pageNum: String(page), pageSize: '8' });
    return wcCards(d.result?.list ?? d.list ?? d);
  }
  async function discover(ctx: SourceContext, site: Site, category: string, page: number): Promise<Card[]> {
    if (site === 'bttwoo')
      return btCards(await get(ctx, site, '/filter?classify=' + category + '&page=' + page), false);
    const d = await wc(ctx, 'video/list', { type1: category, pageNum: String(page) });
    return wcCards(d.list ?? d);
  }
  async function detail(ctx: SourceContext, site: Site, id: string): Promise<Detail> {
    if (site === 'wencai') {
      if (!/^[\w-]{1,128}$/.test(id)) throw badRequest('无效的视频引用');
      const d = object(await wc(ctx, 'video/detail', { id }));
      return {
        title: text(d.vodName),
        episodes: list(d.episodeList)
          .flatMap((ep, i) => {
            const nid = text(ep.nid ?? ep.id);
            return /^[\w-]{1,128}$/.test(nid) ? [{ title: text(ep.name) || '第' + (i + 1) + '集', id: nid }] : [];
          })
          .slice(0, 5000),
      };
    }
    if (!/^\/play\/[^/?#]{1,256}$/.test(id)) throw badRequest('无效的视频引用');
    const root = parseDocument(await get(ctx, site, id));
    const nav = nodes(root, 'nav', (el) => el.attribs.id === 'navbar')[0]?.attribs['x-data'] ?? '';
    const userlink = /userlink:'([^']*)',/.exec(nav)?.[1] ?? '';
    const episodes = nodes(root, 'div', (el) => 'style' in el.attribs).flatMap((div) =>
      nodes(div, 'a', (el) => (el.attribs.href ?? '').includes('/play/')).flatMap((a) => {
        const nid = /handleEpisodeClick\(.*?,\s*'(\d+)'.*?\)/.exec(a.attribs['@click.prevent'] ?? '')?.[1];
        const target = new URL(a.attribs.href!, sites.bttwoo.origin);
        if (!nid || target.origin !== sites.bttwoo.origin || !/^\/play\/[^/]+$/.test(target.pathname)) return [];
        return [
          {
            id: nid,
            title: content(nodes(a, 'span', (el) => 'x-show' in el.attribs)[0]) || '播放',
            video: target.pathname.slice(6),
            userlink,
          },
        ];
      }),
    );
    const seen = new Set<string>();
    return {
      title: content(nodes(root, 'h1')[0]),
      episodes: episodes
        .filter((ep) => {
          const key = ep.id + ':' + ep.video;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
        .slice(0, 5000),
    };
  }
  async function play(
    ctx: SourceContext,
    site: Site,
    id: string,
    ep: Episode,
  ): Promise<{ url: string; headers?: Record<string, string> }> {
    if (site === 'wencai') {
      const d = object(await wc(ctx, 'v2/video/episode/url', { id, nid: ep.id }));
      const url = text(list(d.list)[0]?.url ?? d.url);
      if (!url) throw upstreamError();
      return {
        url: publicHttpUrl(url, new URL(sites.wencai.origin)).href,
        headers: { 'User-Agent': agent, Referer: sites.wencai.origin + '/' },
      };
    }
    const now = String(Date.now()),
      video = ep.video!;
    const sign = createHmac('sha256', video)
      .update(ep.id + ':' + now + ':' + video)
      .digest('hex')
      .slice(0, 32);
    let key = '0';
    if (ep.userlink && ep.userlink !== '0') {
      const bytes = Buffer.from(ep.userlink),
        secret = Buffer.from('nbmovie2024secretkey');
      for (let i = 0; i < bytes.length; i++) bytes[i] = bytes[i]! ^ secret[i % secret.length]!;
      key = bytes.toString('base64').replace(/\+/g, '-').replace(/\//g, '_');
    }
    const doc = json(
      await get(
        ctx,
        site,
        '/video/play?' + new URLSearchParams({ p: ep.id, v: video, q: '1080', s: sign, t: now, k: key }),
      ),
    );
    const urls = list(object(doc.data).quality_urls),
      playableUrls = urls.filter((u) => !u.isvip && !u.locked && text(u.url)),
      url = text((playableUrls.length ? playableUrls : urls).at(-1)?.url);
    if (!url) throw upstreamError();
    return { url: publicHttpUrl(url, new URL(sites.bttwoo.origin)).href };
  }
  const basePage = (): ExtensionPage => ({
    title: 'TV 视频',
    description: '搜索、选集后直接连接视频源播放。',
    forms: [],
    tabs: [
      {
        id: 'search',
        title: '搜索',
        loadAction: 'search-page',
        forms: [
          {
            id: 'search',
            title: '搜索视频',
            submit: '搜索',
            fields: [
              { key: 'query', label: '片名', type: 'text', required: true, placeholder: '输入片名' },
              {
                key: 'site',
                label: '来源',
                type: 'select',
                value: '',
                options: [
                  { value: '', label: '全部来源' },
                  ...Object.entries(sites).map(([value, s]) => ({ value, label: s.name })),
                ],
              },
            ],
          },
        ],
      },
      {
        id: 'discover',
        title: '发现',
        loadAction: 'discover',
        forms: [
          {
            id: 'discover',
            title: '分类浏览',
            submit: '浏览',
            fields: [
              {
                key: 'site',
                label: '来源',
                type: 'select',
                value: 'bttwoo',
                options: Object.entries(sites).map(([value, s]) => ({ value, label: s.name })),
              },
              {
                key: 'category',
                label: '分类',
                type: 'select',
                value: '1',
                options: [
                  { value: '1', label: '电影' },
                  { value: '2', label: '电视剧' },
                  { value: 'animation', label: '动漫' },
                ],
              },
            ],
          },
        ],
      },
      { id: 'live', title: '直播', loadAction: 'live', forms: [] },
    ],
  });
  return {
    descriptor: {
      id: 'video-tv',
      label: 'TV（配置点播 / 直播）',
      version: '1.1.0',
      capabilities: [],
      configSchema: {
        type: 'object',
        properties: {
          liveUrl: { type: 'string', title: '自定义直播列表地址（M3U / TXT，可留空）' },
        },
      },
      extensions: { pages: [{ id: 'tv', title: 'TV 视频' }] },
    },
    validateConfig(config) {
      const value = object(config);
      // Keep 'relayProxyUrl' in the allowlist so legacy saved configs can still be updated (ignored at runtime).
      if (Object.keys(value).some((key) => !['liveUrl', 'configUrls', 'relayProxyUrl'].includes(key)))
        throw badRequest('未知 TV 配置');
      if (value.configUrls !== undefined) {
        if (!Array.isArray(value.configUrls) || value.configUrls.length > 32)
          throw badRequest('最多导入 32 个配置地址');
        for (const address of value.configUrls) {
          if (typeof address !== 'string' || /\.md5(?:[?#]|$)/i.test(address))
            throw badRequest('请使用配置地址，不是 MD5 校验地址');
          publicHttpUrl(address);
        }
      }
      if (value.liveUrl !== undefined && value.liveUrl !== '') {
        if (typeof value.liveUrl !== 'string') throw badRequest('直播列表地址无效');
        publicHttpUrl(value.liveUrl);
      }
    },
    async detail() {
      throw badRequest('请在 TV 视频页面选择剧集');
    },
    async acquire() {
      throw badRequest('在线视频不下载到书库');
    },
    async page(ctx, pageId, action, values) {
      if (pageId !== 'tv') throw badRequest('未知视频页面');
      const page = basePage();
      const builtinAction =
        action &&
        action !== 'probe' &&
        action !== 'refresh-config' &&
        typeof values.site === 'string' &&
        ['bttwoo', 'wencai'].includes(values.site);
      const catalog = builtinAction
        ? ({ rules: [], lives: [], errors: [], configCount: 0 } as TvCatalog)
        : await catalogFor(ctx, action === 'refresh-config');
      const playable = catalog.rules.filter((rule) => rule.type !== 'unsupported');
      const select = page.tabs![0]!.forms[0]!.fields.find((field) => field.key === 'site')!;
      select.options!.push(...playable.map((rule) => ({ value: rule.id, label: rule.name })));
      const ruleCategory = (rule: TvRule): 'supported' | 'non-vod' | 'unsupported' =>
        rule.category ?? (rule.type !== 'unsupported' ? 'supported' : 'unsupported');
      if (catalog.configCount || catalog.errors.length || action === 'refresh-config') {
        const byType: Record<string, number> = {};
        let supported = 0;
        let nonVod = 0;
        let unsupported = 0;
        for (const rule of catalog.rules) {
          const cat = ruleCategory(rule);
          if (cat === 'supported') supported++;
          else if (cat === 'non-vod') nonVod++;
          else unsupported++;
          byType[rule.type] = (byType[rule.type] ?? 0) + 1;
        }
        const summary = { total: catalog.rules.length, supported, nonVod, unsupported, byType };
        const errors = catalog.errors.map((error) => ({ url: new URL(error.url).origin, message: error.message }));
        const priority = { supported: 0, unsupported: 1, 'non-vod': 2 } as const;
        const prioritized = catalog.rules
          .map((rule, idx) => ({ rule, cat: ruleCategory(rule), idx }))
          .sort((a, b) => priority[a.cat] - priority[b.cat] || a.idx - b.idx);
        const STATUS_BUDGET = 60_000;
        const baseOverhead = JSON.stringify({ summary, rules: [], errors, truncated: true }).length;
        let used = baseOverhead;
        const statusRules: Array<{
          id: string;
          name: string;
          type: TvRule['type'];
          category: 'supported' | 'non-vod' | 'unsupported';
          reason?: string;
        }> = [];
        let truncated = false;
        for (const { rule, cat } of prioritized) {
          const entry = {
            id: rule.id,
            name: rule.name,
            type: rule.type,
            category: cat,
            ...(cat === 'non-vod' || !rule.reason ? {} : { reason: rule.reason }),
          };
          const cost = JSON.stringify(entry).length + (statusRules.length ? 1 : 0);
          if (used + cost > STATUS_BUDGET) {
            truncated = true;
            break;
          }
          used += cost;
          statusRules.push(entry);
        }
        page.notice = `已读入 ${catalog.configCount} 份配置：${supported} 个已适配点播，${nonVod} 个非点播规则，${unsupported} 个暂未适配${catalog.errors.length ? `，${catalog.errors.length} 个配置无法读取` : ''}。规则适配不代表源站始终可用。`;
        page.outputs = [
          {
            title: '来源状态',
            format: 'json',
            text: JSON.stringify({
              summary,
              rules: statusRules,
              errors,
              ...(truncated ? { truncated: true } : {}),
            }),
          },
        ];
      }
      if (!action || action === 'refresh-config') return page;
      if (action === 'probe') {
        type ProbeResult = {
          id: string;
          name: string;
          type: string;
          ok: boolean;
          count: number;
          latencyMs: number;
          error?: string;
        };
        const targets: Array<{
          id: string;
          name: string;
          type: string;
          isDrpy?: boolean;
          run: (probeCtx: SourceContext) => Promise<number>;
        }> = [
          ...(Object.keys(sites) as Site[]).map((site) => ({
            id: site,
            name: sites[site].name,
            type: 'builtin',
            run: async (probeCtx: SourceContext) => (await discover(probeCtx, site, '1', 1)).length,
          })),
          ...playable.map((rule) => ({
            id: rule.id,
            name: rule.name,
            type: rule.type,
            isDrpy: rule.type === 'drpy',
            run: async (probeCtx: SourceContext) => {
              const res = await tvRulePage(
                probeCtx,
                rule,
                'discover',
                { site: rule.id, category: rule.type === 'xbpq' || rule.type === 'appysv2' ? '' : '1', page: 1 },
                runRule,
                catalog.parses ?? [],
                open,
              );
              return res.sections?.[0]?.items?.length ?? 0;
            },
          })),
        ];
        const PROBE_CONCURRENCY = 6;
        const DRPY_PROBE_CONCURRENCY = 3;
        const PROBE_SOURCE_TIMEOUT_MS = 6_000;
        const PROBE_TOTAL_BUDGET_MS = 18_000;
        const deadline = Date.now() + PROBE_TOTAL_BUDGET_MS;
        const results: ProbeResult[] = new Array(targets.length);
        let drpyActive = 0;
        const drpyWaiters: Array<() => void> = [];
        const withDrpySlot = async <T>(fn: () => Promise<T>): Promise<T> => {
          if (drpyActive >= DRPY_PROBE_CONCURRENCY) {
            await new Promise<void>((resolve) => drpyWaiters.push(resolve));
          }
          drpyActive++;
          try {
            return await fn();
          } finally {
            drpyActive--;
            drpyWaiters.shift()?.();
          }
        };
        const executeTarget = async (target: (typeof targets)[number]): Promise<ProbeResult> => {
          const remaining = deadline - Date.now();
          if (ctx.signal.aborted || remaining <= 0) {
            return {
              id: target.id,
              name: target.name,
              type: target.type,
              ok: false,
              count: 0,
              latencyMs: 0,
              error: ctx.signal.aborted ? '已取消' : '测活总超时',
            };
          }
          const started = Date.now();
          const probeCtx: SourceContext = {
            ...ctx,
            signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(Math.min(PROBE_SOURCE_TIMEOUT_MS, remaining))]),
          };
          try {
            const count = await target.run(probeCtx);
            const latencyMs = Math.max(0, Date.now() - started);
            return count > 0
              ? { id: target.id, name: target.name, type: target.type, ok: true, count, latencyMs }
              : {
                  id: target.id,
                  name: target.name,
                  type: target.type,
                  ok: false,
                  count: 0,
                  latencyMs,
                  error: '无返回内容',
                };
          } catch (err) {
            const latencyMs = Math.max(0, Date.now() - started);
            const msg = err instanceof Error ? err.message : '访问失败';
            return {
              id: target.id,
              name: target.name,
              type: target.type,
              ok: false,
              count: 0,
              latencyMs,
              error: msg.slice(0, 80),
            };
          }
        };
        let cursor = 0;
        const worker = async () => {
          while (true) {
            const index = cursor++;
            if (index >= targets.length) return;
            const target = targets[index]!;
            results[index] = target.isDrpy
              ? await withDrpySlot(() => executeTarget(target))
              : await executeTarget(target);
          }
        };
        await Promise.all(Array.from({ length: Math.min(PROBE_CONCURRENCY, targets.length) }, () => worker()));
        const okCount = results.filter((r) => r.ok).length;
        page.notice = `测活完成：${okCount}/${results.length} 个点播源可用。`;
        page.outputs = [
          ...(page.outputs ?? []),
          {
            title: '测活结果',
            format: 'json',
            text: JSON.stringify({
              checkedAt: new Date().toISOString(),
              total: results.length,
              okCount,
              results,
            }),
          },
        ];
        return page;
      }
      if (typeof values.site === 'string' && values.site.startsWith('rule-')) {
        const rule = catalog.rules.find((rule) => rule.id === values.site);
        if (!rule) throw badRequest('规则已更新，请刷新来源后重试');
        if (rule.type === 'unsupported') throw badRequest(rule.reason || '此规则尚未适配');
        const result = await tvRulePage(ctx, rule, action, values, runRule, catalog.parses ?? [], open);
        return { ...page, ...result };
      }
      if (action === 'search-page') return { ...page, activeTab: 'search' };
      if (action === 'live' || action === 'live-play' || action === 'live-pref') {
        const live = await livePage(ctx, values, action);
        return {
          ...page,
          ...live,
          forms: live.forms.slice(1),
          tabs: page.tabs!.map((tab) => (tab.id === 'live' ? { ...tab, forms: live.forms.slice(0, 1) } : tab)),
        };
      }
      if (action === 'search' || action === 'discover') {
        const query = action === 'search' ? input(values, 'query', 200) : '';
        const round = Number(values.round ?? 0);
        if (!Number.isInteger(round) || round < 0 || round > 500) throw badRequest('无效搜索批次');
        const selected = values.site
          ? [siteId(values.site)]
          : action === 'search'
            ? round === 0
              ? (Object.keys(sites) as Site[])
              : []
            : ['bttwoo' as Site];
        const pn = pageNumber(values.page);
        const category = values.category ?? '1';
        if (!['1', '2', 'animation'].includes(String(category))) throw badRequest('未知视频分类');
        const results = await Promise.allSettled(
          selected.map(async (site) => ({
            site,
            cards:
              action === 'search'
                ? await search(ctx, site, query, pn)
                : await discover(
                    ctx,
                    site,
                    category === 'animation' ? (site === 'bttwoo' ? '3' : '4') : String(category),
                    pn,
                  ),
          })),
        );
        const items: NonNullable<ExtensionPage['sections']>[number]['items'] = [];
        const failures: string[] = [];
        results.forEach((result, i) => {
          if (result.status === 'rejected') {
            failures.push(sites[selected[i]!].name);
            return;
          }
          for (const card of result.value.cards)
            items.push({
              title: card.title,
              description: [sites[result.value.site].name, card.description].filter(Boolean).join(' · '),
              ...(card.poster ? { poster: card.poster } : {}),
              forms: [form('episodes', card.title, { site: result.value.site, ref: card.id }, '查看剧集')],
            });
        });
        // Freeze batch membership before applying live health hints. A failed source
        // must not displace an unvisited source across the next round boundary.
        const searchableRules = action === 'search' && !values.site
          ? playable.filter((rule) => rule.searchable !== false)
          : [];
        const catalogVersion = createHash('sha256')
          .update(JSON.stringify(searchableRules.map((rule) => rule.id)))
          .digest('hex').slice(0, 16);
        if (round > 0 && values.catalogVersion && values.catalogVersion !== catalogVersion)
          throw badRequest('搜索来源已更新，请重新搜索');
        const batchSize = 4;
        const now = Date.now();
        const batch = searchableRules.slice(round * batchSize, (round + 1) * batchSize)
          .sort((a, b) => Number((ruleCooldown.get(a.id) ?? 0) > now) - Number((ruleCooldown.get(b.id) ?? 0) > now));
        const imported = await Promise.allSettled(
          batch.map((rule) =>
            tvRulePage(
              { ...ctx, signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(7000)]) },
              rule,
              action,
              { ...values, site: rule.id },
              runRule,
              catalog.parses ?? [],
              open,
            ),
          ),
        );
        imported.forEach((result, index) => {
          const rule = batch[index]!;
          if (result.status === 'rejected') {
            ruleCooldown.set(rule.id, Date.now() + COOLDOWN_MS);
            failures.push(rule.name);
          } else {
            ruleCooldown.delete(rule.id);
            items.push(...(result.value.sections?.[0]?.items ?? []).slice(0, 30));
          }
        });
        page.activeTab = action === 'search' ? 'search' : 'discover';
        page.sections = [
          {
            title: action === 'search' ? '搜索结果' : '发现视频',
            emptyText: '暂无结果，请换个片名或来源。',
            items: items.slice(0, 200),
          },
        ];
        if (failures.length) {
          page.notice = failures.join('、') + '暂时无法访问，请换源或稍后重试。';
          page.noticeKind = 'error';
        }
        if (items.length && pn < 500)
          page.forms = [form(action, '第 ' + pn + ' 页', { ...values, query, page: pn + 1 }, '下一页')];
        if (action === 'search' && !values.site && (round + 1) * batchSize < searchableRules.length)
          page.forms = [form('search', '继续搜索其他来源', { ...values, query, catalogVersion, round: round + 1 }, '下一页')];
        return page;
      }
      if (action !== 'episodes' && action !== 'play') throw badRequest('未知视频操作');
      const site = siteId(values.site),
        id = input(values, 'ref');
      const d = await detail(ctx, site, id);
      page.title = d.title || 'TV 视频';
      // Page the episode list to keep extension payloads and mobile layouts bounded.
      const pn = pageNumber(values.page),
        offset = (pn - 1) * 100;
      const items = d.episodes.slice(offset, offset + 100).map((ep, i) => ({
        title: ep.title,
        forms: [form('play', ep.title, { site, ref: id, episode: offset + i, page: pn }, '播放')],
      }));
      const pager: ExtensionForm[] = [];
      if (pn > 1) pager.push(form('episodes', '上一页', { site, ref: id, page: pn - 1 }, '上一页'));
      if (offset + 100 < d.episodes.length)
        pager.push(form('episodes', '下一页', { site, ref: id, page: pn + 1 }, '下一页'));
      if (pager.length) items.push({ title: '第 ' + pn + ' 页', forms: pager });
      page.sections = [{ title: '剧集列表', emptyText: '暂无可播放剧集，请换一个来源。', items }];
      if (action === 'play') {
        const index = Number(values.episode);
        if (!Number.isInteger(index) || index < 0 || !d.episodes[index]) throw badRequest('无效剧集');
        const ep = d.episodes[index]!;
        const played = await play(ctx, site, id, ep);
        page.playback = {
          title: page.title + ' · ' + ep.title,
          ...played,
          kind: /\.mp4$/i.test(new URL(played.url).pathname) ? 'file' : 'hls',
        };
      }
      return page;
    },
  };
}
