import { createHash } from 'node:crypto';
import { badRequest } from '../lib/errors.ts';
import type { ExtensionPage } from './extensions.ts';
import type { SourceContext } from './types.ts';
import type { PlaybackRequest } from './source-playback.ts';
import { openPublicHttp, publicHttpUrl, readPublicText, upstreamError } from './public-http.ts';

const lists: Array<{ id: string; name: string; url: string; ua?: string }> = [
  { id: 'xc-live', name: 'Yoursmile 直播', url: 'https://raw.githubusercontent.com/yoursmile66/TVBox/main/live.txt' },
  {
    id: 'combined',
    name: '综合直播',
    url: 'http://193.123.86.190:14888/TV/iptv.php',
    ua: 'bingcha/1.1 (mianfeifenxiang)',
  },
  { id: 'iptv', name: '央视与卫视', url: 'https://raw.githubusercontent.com/Kimentanm/aptv/master/m3u/iptv.m3u' },
  { id: 'huya', name: '虎牙一起看', url: 'https://sub.ottiptv.cc/huyayqk.m3u' },
  { id: 'douyu', name: '斗鱼一起看', url: 'https://sub.ottiptv.cc/douyuyqk.m3u' },
  { id: 'yy', name: 'YY 轮播', url: 'https://sub.ottiptv.cc/yylunbo.m3u' },
];
export interface LiveChannel {
  id: string;
  title: string;
  group: string;
  url: string;
  headers: Record<string, string>;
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
    if (group === '列表更新时间' || group === '历年春晚' || /测试$/.test(name)) return;
    try {
      const [address, suffix] = raw.split('|', 2);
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
      if (/\.(?:flv|mpd|mkv|ts|mp3|aac)$/i.test(url.pathname)) throw Error();
      if (/(?:^|\/)audio\/|_audio\//i.test(url.pathname)) throw Error();
      const id = createHash('sha256')
        .update(group + '\0' + name + '\0' + url.href)
        .digest('hex')
        .slice(0, 24);
      if (seen.has(id)) return;
      seen.add(id);
      channels.push({ id, title: name.trim(), group: group.slice(0, 120), url: url.href, headers: requestHeaders });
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
          add(name, address);
        }
      }
    }
  }
  return { channels, unsupported };
}

export function createLiveTv(
  open = openPublicHttp,
  imported?: (ctx: SourceContext) => Promise<Array<{ id: string; name: string; url: string }>>,
) {
  const cache = new Map<string, { expires: number; value: ReturnType<typeof parseLiveList> }>();
  return async function livePage(
    ctx: SourceContext,
    values: Record<string, unknown>,
    playing: boolean,
  ): Promise<ExtensionPage> {
    const config = ctx.instance.config as { liveUrl?: string } | null;
    const defaults = [...lists, ...((await imported?.(ctx)) ?? [])];
    const sources = config?.liveUrl
      ? [...defaults, { id: 'custom', name: '自定义直播', url: config.liveUrl }]
      : defaults;
    const sourceId = values.source ?? 'xc-live',
      source = sources.find((s) => s.id === sourceId);
    if (!source) throw badRequest('未知直播来源');
    let entry = cache.get(source.url);
    if (!entry || entry.expires < Date.now()) {
      const { response, url } = await open(
        publicHttpUrl(source.url),
        {
          'User-Agent': 'ua' in source && typeof source.ua === 'string' ? source.ua : 'okhttp/4.12.0',
          'accept-encoding': 'gzip, deflate',
        },
        ctx.signal,
      );
      if (response.statusCode !== 200 || /^video\//i.test(String(response.headers['content-type'] ?? ''))) {
        response.destroy();
        throw upstreamError();
      }
      const value = parseLiveList(await readPublicText(response), url);
      if (!value.channels.length) throw badRequest('直播来源没有网页可用的频道，请换一个来源', 'TV_LIVE_EMPTY');
      entry = { value, expires: Date.now() + 60000 };
      if (cache.size >= 8) cache.delete(cache.keys().next().value!);
      cache.set(source.url, entry);
    }
    const { channels, unsupported } = entry.value;
    const groups = [...new Set(channels.map((c) => c.group))];
    const group = typeof values.group === 'string' && groups.includes(values.group) ? values.group : '';
    const query = typeof values.query === 'string' ? values.query.trim().slice(0, 120) : '';
    const page = Number(values.page ?? 1);
    if (!Number.isInteger(page) || page < 1 || page > 100) throw badRequest('无效直播页码');
    const filtered = channels.filter(
      (c) =>
        (!group || c.group === group) && (!query || c.title.toLocaleLowerCase().includes(query.toLocaleLowerCase())),
    );
    const grouped: Array<{ title: string; group: string; lines: LiveChannel[] }> = [];
    const byKey = new Map<string, { title: string; group: string; lines: LiveChannel[] }>();
    for (const channel of filtered) {
      const key = channel.group + '\0' + channel.title.toLocaleLowerCase();
      let bucket = byKey.get(key);
      if (!bucket) {
        bucket = { title: channel.title, group: channel.group, lines: [] };
        byKey.set(key, bucket);
        grouped.push(bucket);
      }
      bucket.lines.push(channel);
    }
    for (const bucket of grouped)
      bucket.lines.sort((a, b) => Number(b.url.startsWith('https:')) - Number(a.url.startsWith('https:')));
    const selected = grouped.slice((page - 1) * 50, page * 50);
    const formValues = { source: source.id, group, query };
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
                return {
                  id: 'live-play',
                  title: channel.title,
                  submit: lineCount > 1 ? `线路 ${index + 1} (${proto})` : `播放 (${proto})`,
                  fields: [],
                  values: { ...formValues, page, channel: line.id },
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
          text: JSON.stringify({ name: source.name, url: source.url }),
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
    if (grouped.length > page * 50)
      result.forms.push({
        id: 'live',
        title: '下一页',
        submit: '下一页',
        fields: [],
        values: { ...formValues, page: page + 1 },
      });
    if (playing) {
      const channel = channels.find((c) => c.id === values.channel);
      if (!channel) throw badRequest('频道已更新，请刷新列表后重选', 'TV_LIVE_CHANNEL');
      const playback: PlaybackRequest = {
        title: channel.title,
        url: channel.url,
        headers: {
          ...('ua' in source && typeof source.ua === 'string' ? { 'User-Agent': source.ua } : {}),
          ...channel.headers,
        },
        kind: /\.mp4$/i.test(new URL(channel.url).pathname) ? 'file' : 'hls',
      };
      result.playback = playback;
    }
    return result;
  };
}
