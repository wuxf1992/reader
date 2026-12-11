import { XMLParser } from 'fast-xml-parser';
import type { SourceContext } from '../sources/types.ts';
import type { ExtensionPage, ExtensionForm } from '../sources/extensions.ts';
import { badRequest } from '../lib/errors.ts';
import { openPublicHttp, publicHttpUrl, readPublicText } from '../sources/public-http.ts';
import { runTvRule } from './runtime.ts';
import { record, type TvRule, type TvObject, type TvParse } from './config.ts';
import {
  appYsV2Discover,
  appYsV2Episodes,
  appYsV2Play,
  appYsV2Search,
  xbpqDiscover,
  xbpqEpisodes,
  xbpqPlay,
  xbpqSearch,
} from './xbpq.ts';
const array = (v: unknown): TvObject[] =>
  Array.isArray(v) ? v.map(record) : v && typeof v === 'object' ? [record(v)] : [];
const text = (v: unknown) => (typeof v === 'string' || typeof v === 'number' ? String(v) : '');
const form = (id: string, title: string, values: Record<string, unknown>, submit: string): ExtensionForm => ({
  id,
  title,
  values,
  submit,
  fields: [],
});

/** Resolve a TVBox parse:1 URL through imported type:1 JSON parsers (metadata-only, zero media bytes). */
async function resolveViaJsonParses(
  rawUrl: string,
  parses: TvParse[],
  signal: AbortSignal,
  open = openPublicHttp,
): Promise<{ url: URL; headers: Record<string, string> } | undefined> {
  if (!parses.length) return undefined;
  const attempts = parses.slice(0, 4).map(async (parser) => {
    const endpoint = publicHttpUrl(parser.url + encodeURIComponent(rawUrl));
    const { response } = await open(
      endpoint,
      { 'User-Agent': 'okhttp/4.12.0', 'accept-encoding': 'gzip, deflate' },
      AbortSignal.any([signal, AbortSignal.timeout(6000)]),
    );
    const mime = String(response.headers['content-type'] ?? '');
    if (response.statusCode !== 200 || /^(?:video|audio)\//i.test(mime) || /mpegurl|octet-stream/i.test(mime)) {
      response.destroy();
      throw Error('parser_unavailable');
    }
    const body = await readPublicText(response, 256 * 1024);
    const doc = record(JSON.parse(body));
    const resolved = text(doc.url || record(doc.data).url).trim();
    if (!resolved) throw Error('parser_empty');
    const url = publicHttpUrl(resolved);
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(record(doc.header || doc.headers || record(doc.data).header))) {
      if (
        ['user-agent', 'referer', 'origin'].includes(key.toLowerCase()) &&
        typeof value === 'string' &&
        value.length <= 2048 &&
        !/[\r\n\0]/.test(value)
      )
        headers[key] = value;
    }
    return { url, headers };
  });
  try {
    return await Promise.any(attempts);
  } catch {
    return undefined;
  }
}

export async function tvRulePage(
  ctx: SourceContext,
  rule: TvRule,
  action: string,
  values: Record<string, unknown>,
  runRule = runTvRule,
  parses: TvParse[] = [],
  open = openPublicHttp,
): Promise<ExtensionPage> {
  const pn = Number(values.page ?? 1);
  if (!Number.isInteger(pn) || pn < 1 || pn > 500) throw badRequest('无效页码');
  async function call(method: string, args: unknown[]): Promise<TvObject> {
    if (rule.type === 'drpy') return runRule(ctx, rule, method, args);
    if (rule.type === 'xbpq' || rule.type === 'appysv2') {
      const opts = { page: pn, signal: ctx.signal, open };
      if (rule.type === 'xbpq') {
        if (method === 'category') return xbpqDiscover(rule, String(args[0] ?? '') || undefined, opts);
        if (method === 'search') return xbpqSearch(rule, String(args[0] ?? ''), opts);
        if (method === 'detail') return xbpqEpisodes(rule, String(args[0] ?? ''), opts);
        if (method === 'play') return xbpqPlay(rule, String(args[0] ?? ''), String(args[1] ?? ''), opts);
      } else {
        if (method === 'category') return appYsV2Discover(rule, String(args[0] ?? '') || undefined, opts);
        if (method === 'search') return appYsV2Search(rule, String(args[0] ?? ''), opts);
        if (method === 'detail') return appYsV2Episodes(rule, String(args[0] ?? ''), opts);
        if (method === 'play') return appYsV2Play(rule, String(args[0] ?? ''), String(args[1] ?? ''), opts);
      }
      throw badRequest('不支持的视频操作');
    }
    if (!rule.api) throw badRequest(rule.reason || '此来源尚未适配');
    const url = publicHttpUrl(rule.api);
    url.searchParams.set('ac', 'detail');
    if (method === 'search') {
      url.searchParams.set('wd', String(args[0]));
      url.searchParams.set('pg', String(pn));
    } else if (method === 'detail') url.searchParams.set('ids', String(args[0]));
    else if (method === 'category') {
      url.searchParams.set('t', String(args[0]));
      url.searchParams.set('pg', String(pn));
    }
    const { response } = await open(
      url,
      { 'User-Agent': 'okhttp/4.12.0', 'accept-encoding': 'gzip, deflate' },
      ctx.signal,
    );
    if (response.statusCode !== 200 || /^video\//i.test(String(response.headers['content-type']))) {
      response.destroy();
      throw badRequest('来源访问失败，请换源', 'TV_SOURCE_UNAVAILABLE');
    }
    const body = await readPublicText(response);
    try {
      return record(JSON.parse(body));
    } catch {
      const parsed = record(
        new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '', processEntities: false }).parse(body),
      );
      const rss = record(parsed.rss),
        list = record(rss.list);
      if (!rss.list) throw badRequest('来源返回的不是点播接口数据', 'TV_SOURCE_FORMAT');
      return {
        page: Number(list.page || 1),
        pagecount: Number(list.pagecount || 1),
        list: array(list.video).map((v) => ({
          vod_id: text(v.id),
          vod_name: text(v.name),
          vod_pic: text(v.pic),
          vod_content: text(v.des),
          vod_remarks: text(v.note),
          vod_play_from: array(record(v.dl).dd)
            .map((x) => text(x.flag))
            .join('$$$'),
          vod_play_url: array(record(v.dl).dd)
            .map((x) => text(x['#text']))
            .join('$$$'),
        })),
      };
    }
  }
  const page: ExtensionPage = { title: rule.name, forms: [], activeTab: action === 'discover' ? 'discover' : 'search' };
  if (action === 'search' || action === 'discover') {
    const query = typeof values.query === 'string' ? values.query.trim() : '';
    if (action === 'search' && (!query || query.length > 200)) throw badRequest('请输入片名');
    const category = rule.type === 'xbpq' || rule.type === 'appysv2' ? (values.category ? String(values.category) : '') : values.category === 'animation' ? '3' : String(values.category || '1');
    const result = await call(
      action === 'search' ? 'search' : 'category',
      action === 'search' ? [query, false, pn] : [category, pn, true, {}],
    );
    const items = array(result.list)
      .slice(0, 100)
      .flatMap((item) => {
        const ref = text(item.vod_id),
          title = text(item.vod_name);
        if (!ref || !title) return [];
        let poster: string | undefined;
        const rawPic = text(item.vod_pic).trim();
        if (rawPic && rawPic.length <= 2048) {
          try {
            poster = publicHttpUrl(rawPic, new URL(rule.origin)).href;
          } catch {}
        }
        return [
          {
            title,
            description: [rule.name, text(item.vod_remarks)].filter(Boolean).join(' · '),
            ...(poster ? { poster } : {}),
            forms: [form('episodes', title, { site: rule.id, ref }, '查看剧集')],
          },
        ];
      });
    page.sections = [
      {
        title: action === 'search' ? '搜索结果' : '点播节目',
        emptyText: '此来源未找到匹配节目，请换片名或来源。',
        items,
      },
    ];
    if (Number(result.pagecount) > pn) page.forms.push(form(action, '下一页', { ...values, page: pn + 1 }, '下一页'));
    return page;
  }
  const ref = text(values.ref);
  if (!ref || ref.length > 16000) throw badRequest('无效节目引用');
  const detail = await call('detail', [ref]),
    vod = array(detail.list)[0];
  if (!vod) throw badRequest('目录读取失败，请换源');
  const flags = text(vod.vod_play_from).split('$$$'),
    lines = text(vod.vod_play_url).split('$$$');
  const episodes = lines
    .flatMap((line, lineIndex) =>
      line.split('#').flatMap((episode) => {
        const sep = episode.indexOf('$');
        if (sep < 0) return [];
        return [
          { title: episode.slice(0, sep) || '播放', id: episode.slice(sep + 1), flag: flags[lineIndex] || '默认线路' },
        ];
      }),
    )
    .slice(0, 5000);
  const episodePage = Number(values.episodepage ?? 1);
  if (!Number.isInteger(episodePage) || episodePage < 1 || episodePage > 100) throw badRequest('无效剧集页码');
  const offset = (episodePage - 1) * 100;
  page.title = text(vod.vod_name) || rule.name;
  page.sections = [
    {
      title: '剧集列表',
      emptyText: '此来源没有网页可播放剧集。',
      items: episodes.slice(offset, offset + 100).map((ep, i) => ({
        title: ep.title,
        description: ep.flag,
        forms: [form('play', ep.title, { site: rule.id, ref, episode: offset + i, episodepage: episodePage }, '播放')],
      })),
    },
  ];
  if (offset + 100 < episodes.length)
    page.forms.push(form('episodes', '下一页', { site: rule.id, ref, episodepage: episodePage + 1 }, '下一页'));
  if (episodePage > 1)
    page.forms.push(form('episodes', '上一页', { site: rule.id, ref, episodepage: episodePage - 1 }, '上一页'));
  if (action === 'play') {
    const index = Number(values.episode),
      ep = episodes[index];
    if (!Number.isInteger(index) || !ep) throw badRequest('无效剧集');
    const play = rule.type === 'drpy' || rule.type === 'xbpq' || rule.type === 'appysv2' ? await call('play', [ep.flag, ep.id, []]) : { parse: 0, url: ep.id };
    let url: URL;
    const headers: Record<string, string> = {};
    if (Number(play.parse || 0) !== 0) {
      const parsed = await resolveViaJsonParses(text(play.url), parses, ctx.signal, open);
      if (!parsed)
        throw badRequest('此来源需要专用嗅探或外部解析器，当前网页尚未适配，请换源', 'TV_PARSE_REQUIRED');
      url = parsed.url;
      Object.assign(headers, parsed.headers);
    } else {
      url = publicHttpUrl(text(play.url), new URL(rule.origin));
    }
    for (const [key, value] of Object.entries(record(play.header || play.headers)))
      if (
        ['user-agent', 'referer', 'origin'].includes(key.toLowerCase()) &&
        typeof value === 'string' &&
        value.length <= 2048 &&
        !/[\r\n\0]/.test(value)
      )
        headers[key] = value;
    page.playback = {
      title: (page.title + ' · ' + ep.title).slice(0, 320),
      url: url.href,
      headers,
      kind: /\.mp4$/i.test(url.pathname) ? 'file' : 'hls',
    };
  }
  return page;
}
