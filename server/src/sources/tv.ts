// Protocol ports adapted from MarcoMovie, Copyright (C) 2026 Pilipala, GPL-3.0-only.
// Pinned source and license: docs/tv-sources.md. Only metadata is fetched here.
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { parseDocument, DomUtils } from 'htmlparser2';
import type { Element, AnyNode } from 'domhandler';
import { AppError, badRequest } from '../lib/errors.ts';
import type { ExtensionForm, ExtensionPage } from './extensions.ts';
import type { SourceContext, SourceProvider } from './types.ts';
import { openPublicHttp, publicHttpUrl, readPublicText, upstreamError } from './public-http.ts';

const sites = {
  bttwoo: { name: '比特', origin: 'https://www.bttwo.life' },
  wencai: { name: '文采', origin: 'https://www.sizhengxt.com' },
} as const;
type Site = keyof typeof sites;
const agent =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Safari/537.36';
type Card = { id: string; title: string; description?: string };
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

export function createTvProvider(options: { open?: typeof openPublicHttp } = {}): SourceProvider {
  const open = options.open ?? openPublicHttp;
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
        const title = nodes(node, 'img', (el) => hasClass(el, 'object-cover'))[0]?.attribs.alt;
        if (!href || !title) return [];
        const url = publicHttpUrl(href, new URL(sites.bttwoo.origin));
        if (url.origin !== sites.bttwoo.origin || !/^\/play\/[^/]+$/.test(url.pathname) || seen.has(url.pathname))
          return [];
        seen.add(url.pathname);
        return [{ id: url.pathname, title }];
      })
      .slice(0, 100);
  }
  const wcCards = (data: unknown): Card[] =>
    list(data)
      .flatMap((it) => {
        const id = text(it.vodId || it.id),
          title = text(it.vodName || it.title);
        return id && title ? [{ id, title, description: text(it.vodVersion || it.vodRemarks || it.remarks) }] : [];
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
      url = text(urls.at(-1)?.url);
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
    ],
  });
  return {
    descriptor: {
      id: 'video-tv',
      label: 'TV 视频（比特 / 文采）',
      version: '1.0.0',
      capabilities: [],
      extensions: { pages: [{ id: 'tv', title: 'TV 视频' }] },
    },
    validateConfig(config) {
      if (Object.keys(object(config)).length) throw badRequest('TV 视频当前使用内置的两个来源');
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
      if (!action) return page;
      if (action === 'search' || action === 'discover') {
        const query = action === 'search' ? input(values, 'query', 200) : '';
        const selected = values.site
          ? [siteId(values.site)]
          : action === 'search'
            ? (Object.keys(sites) as Site[])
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
              forms: [form('episodes', card.title, { site: result.value.site, ref: card.id }, '查看剧集')],
            });
        });
        page.activeTab = action === 'search' ? 'search' : 'discover';
        page.sections = [
          { title: action === 'search' ? '搜索结果' : '发现视频', emptyText: '暂无结果，请换个片名或来源。', items },
        ];
        if (failures.length) {
          page.notice = failures.join('、') + '暂时无法访问，请换源或稍后重试。';
          page.noticeKind = 'error';
        }
        if (items.length && pn < 500)
          page.forms = [form(action, '第 ' + pn + ' 页', { ...values, query, page: pn + 1 }, '下一页')];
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
        page.playback = { title: page.title + ' · ' + ep.title, ...(await play(ctx, site, id, ep)) };
      }
      return page;
    },
  };
}
