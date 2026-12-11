import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { parseLiveList, createLiveTv } from '../src/sources/tv-live.ts';
import { SourcePlayback } from '../src/sources/source-playback.ts';
import { publicHttpUrl } from '../src/sources/public-http.ts';
import { decodeTvConfig, createTvCatalog } from '../src/tv/config.ts';
import { createCipheriv } from 'node:crypto';
import type { SourceContext } from '../src/sources/types.ts';
import { extensionPage } from '../src/sources/extensions.ts';
import { tvRulePage } from '../src/tv/pages.ts';
import type { TvRule } from '../src/tv/config.ts';
const ctx: SourceContext = {
  userId: 'member',
  signal: AbortSignal.timeout(10000),
  instance: { id: 'tv', pluginId: 'reader.tv', sourceType: 'video-tv', name: 'TV', enabled: true, config: {} },
};
const message = (body: string) =>
  Object.assign(Readable.from([body]), {
    statusCode: 200,
    headers: { 'content-type': 'text/plain' },
  }) as IncomingMessage;
test('adapted rule episode forms and pagination survive the host protocol through playback', async () => {
  const rule: TvRule = { id: 'rule-fixture', name: 'Fixture', type: 'drpy', origin: 'https://source.example.test' };
  const run = async (_ctx: SourceContext, _rule: TvRule, method: string) =>
    method === 'play'
      ? { parse: 0, url: 'https://media.example.test/live.m3u8' }
      : {
          list: [
            {
              vod_name: '节目',
              vod_play_from: '线路',
              vod_play_url: Array.from({ length: 201 }, (_, i) => `第${i + 1}集$${i}`).join('#'),
            },
          ],
        };
  const validate = (page: Awaited<ReturnType<typeof tvRulePage>>) =>
    extensionPage({ ...page, tabs: [{ id: 'search', title: '搜索', forms: [] }] });
  const first = validate(await tvRulePage(ctx, rule, 'episodes', { ref: '17' }, run));
  assert.equal(first.sections![0]!.items.length, 100);
  const next = first.forms[0]!.values!;
  assert.equal(next.episodepage, 2);
  const second = validate(await tvRulePage(ctx, rule, 'episodes', next, run));
  const values = second.sections![0]!.items[0]!.forms![0]!.values!;
  assert.equal(values.episode, 100);
  assert.equal(values.episodepage, 2);
  const playing = validate(await tvRulePage(ctx, rule, 'play', values, run));
  assert.equal(playing.playback!.url, 'https://media.example.test/live.m3u8');
});
test('M3U/TXT channel lists preserve groups and safe headers, reject private/unsupported addresses', () => {
  const body =
    '#EXTM3U\n#EXTINF:-1 group-title="央视" http-user-agent="APTV",CCTV1\nhttp://8.8.8.8:88/live.php?id=1\n#EXTINF:-1 group-title="卫视",频道,带逗号\nhttps://cdn.example.test/live\n#EXTINF:-1,private\nhttp://127.0.0.1/live.m3u8\n#EXTINF:-1,udp\nudp://239.1.1.1:1234\n';
  const parsed = parseLiveList(body, new URL('https://lists.example.test/list.m3u'));
  assert.equal(parsed.channels.length, 2);
  assert.equal(parsed.unsupported, 2);
  assert.equal(parsed.channels[0]!.headers['User-Agent'], 'APTV');
  assert.equal(parsed.channels[1]!.title, '频道,带逗号');
  const txt = parseLiveList(
    '央视,#genre#\nCCTV1,https://cdn.example.test/live.m3u8\n',
    new URL('https://lists.example.test/live.txt'),
  );
  assert.equal(txt.channels[0]!.group, '央视');
  assert.throws(() => parseLiveList('#EXTM3U\n#EXT-X-TARGETDURATION:3\n#EXTINF:3,\na.ts', new URL('https://a.test/')));
  for (const address of [
    'http://10.1.1.1:80/a',
    'http://169.254.169.254/a',
    'http://[::1]/a',
    'http://[::ffff:127.0.0.1]/a',
  ])
    assert.throws(() => publicHttpUrl(address));
  assert.equal(publicHttpUrl('http://8.8.8.8:88/a').port, '88');
});
test('channel selection is resolved from server list, paginated and cached without reading media', async () => {
  let requests = 0;
  const live = createLiveTv(async (url) => {
    requests++;
    return {
      url,
      response: message(
        '#EXTM3U\n' +
          Array.from(
            { length: 70 },
            (_, i) => `#EXTINF:-1 group-title="央视",CCTV${i}\nhttps://cdn.example.test/live/${i}`,
          ).join('\n'),
      ),
    };
  });
  const first = extensionPage(await live(ctx, {}, false));
  assert.equal(first.sections![0]!.items.length, 50);
  assert.equal(requests, 1);
  const play = extensionPage(await live(ctx, first.sections![0]!.items[0]!.forms![0]!.values!, true));
  assert.equal(play.playback!.kind, 'hls');
  assert.equal(play.playback!.url, 'https://cdn.example.test/live/0');
  assert.equal(requests, 1);
  await assert.rejects(live(ctx, { channel: 'forged' }, true));
  const filtered = await live(ctx, { query: 'CCTV69' }, false);
  assert.equal(filtered.sections![0]!.items.length, 1);
  const playback = new SourcePlayback().create(
    { userId: 'member', sourceId: 'tv', authVersion: 1 },
    { title: 'live', url: 'http://8.8.8.8:88/live.php?id=1', kind: 'hls' },
  );
  assert.equal(playback.kind, 'hls');
});
test('TVBox config decoding handles comments, image wrappers, embedded-key CBC and checksum mistakes', () => {
  const plain = '// comment\n{"sites":[{"key":"x","type":1,"api":"https://api.example.test/vod?x=//a"},],"lives":[],}';
  assert.equal(decodeTvConfig(Buffer.from(plain)).sites.length, 1);
  assert.equal(
    decodeTvConfig(Buffer.from('JPEGpayloadabcdefgh**' + Buffer.from(plain).toString('base64'))).sites.length,
    1,
  );
  const key = '247',
    iv = '1796431909842',
    cipher = createCipheriv('aes-128-cbc', Buffer.from(key.padEnd(16, '0')), Buffer.from(iv.padEnd(16, '0'))),
    data = Buffer.concat([cipher.update(plain), cipher.final()]).toString('hex');
  const wrapper = '2423' + Buffer.from(key).toString('hex') + '2324' + data + Buffer.from(iv).toString('hex');
  assert.equal(decodeTvConfig(Buffer.from(wrapper)).sites.length, 1);
  assert.throws(() => decodeTvConfig(Buffer.from('a'.repeat(32))), { code: 'TV_CONFIG_CHECKSUM' });
  assert.throws(() => decodeTvConfig(Buffer.from('eval("hello")')));
});
test('config imports deduplicate sources, classify CMS and keep Android-only rules visibly unsupported', async () => {
  const load = createTvCatalog(async (url) => ({
    url,
    response: message(
      JSON.stringify({
        sites: [
          { key: 'a', name: 'CMS', type: 1, api: 'https://api.example.test/vod' },
          { key: 'a2', name: 'same', type: 1, api: 'https://api.example.test/vod' },
          { key: 'x', name: 'Android', type: 3, api: 'csp_Unknown' },
        ],
        lives: [{ name: '直播', url: './live.m3u' }],
      }),
    ),
  }));
  const catalog = await load(['https://list.example.test/tv.json'], ctx.signal);
  assert.equal(catalog.rules.length, 2);
  assert.equal(catalog.rules[0]!.type, 'cms-json');
  assert.match(catalog.rules[1]!.reason!, /安卓/);
  assert.equal(catalog.lives[0]!.url, 'https://list.example.test/live.m3u');
});
test('live TV filters pure-audio streams and aggregates multi-line channels with HTTPS first', async () => {
  const live = createLiveTv(async (url) => ({
    url,
    response: message(
      [
        '央视,#genre#',
        'CCTV3,http://8.8.8.8:8080/live/cctv3.m3u8',
        'CCTV3,https://cdn.example.test/audio/cctv3_2.m3u8',
        'CCTV3,https://cdn.example.test/live/cctv3_hd.m3u8',
      ].join('\n'),
    ),
  }));
  const page = extensionPage(await live(ctx, {}, false));
  assert.equal(page.sections![0]!.items.length, 1);
  const cctv3 = page.sections![0]!.items[0]!;
  assert.equal(cctv3.title, 'CCTV3');
  assert.equal(cctv3.forms!.length, 2);
  assert.match(cctv3.description!, /2 条线路/);
  const firstPlay = extensionPage(await live(ctx, cctv3.forms![0]!.values!, true));
  assert.equal(firstPlay.playback!.url, 'https://cdn.example.test/live/cctv3_hd.m3u8');
  const secondPlay = extensionPage(await live(ctx, cctv3.forms![1]!.values!, true));
  assert.equal(secondPlay.playback!.url, 'http://8.8.8.8:8080/live/cctv3.m3u8');
});
test('live TV demotes known bad CCTV1 line, persists preferred/demoted/favorites, and caches with version', async () => {
  const store = new Map<string, string>();
  const userCtx: SourceContext = {
    ...ctx,
    storage: {
      get: async (k) => store.get(k),
      set: async (k, v) => void store.set(k, v),
      delete: async (k) => void store.delete(k),
    },
  };
  let fetches = 0;
  const live = createLiveTv(async (url) => {
    fetches++;
    return {
      url,
      response: message(
        [
          '央视,#genre#',
          'CCTV1,http://120.76.248.139/live/bfgd/4200000489.m3u8',
          'CCTV1,http://8.8.8.8:8080/live/cctv1_good.m3u8',
          'CCTV1,http://8.8.8.8:8080/live/cctv1_alt.m3u8',
        ].join('\n'),
      ),
    };
  }, undefined, undefined);
  const initial = extensionPage(await live(userCtx, {}, 'live'));
  const cctv1 = initial.sections![0]!.items[0]!;
  assert.equal(cctv1.forms!.length, 3);
  // Known bad upstream URL is demoted to the last line automatically.
  const firstUrl = extensionPage(await live(userCtx, cctv1.forms![0]!.values!, 'live-play')).playback!.url;
  assert.equal(firstUrl, 'http://8.8.8.8:8080/live/cctv1_good.m3u8');
  assert.match(cctv1.forms![2]!.submit, /标错/);

  // Prefer line 2 -> persisted in prefs while keeping stable line numbering (still index 1).
  const altId = String(cctv1.forms![1]!.values!.channel);
  await live(userCtx, { op: 'prefer', title: 'CCTV1', channel: altId }, 'live-pref');
  await live(userCtx, { op: 'favorite', title: 'CCTV1' }, 'live-pref');
  const updated = extensionPage(await live(userCtx, {}, 'live'));
  assert.equal(updated.sections![0]!.items[0]!.forms![1]!.values!.channel, altId);
  const prefsOut = JSON.parse(updated.outputs!.find((o) => o.title === '直播偏好')!.text);
  assert.equal(prefsOut.preferred.CCTV1, altId);
  assert.deepEqual(prefsOut.favorites, ['CCTV1']);
  assert.equal(typeof prefsOut.version, 'string');
  assert.equal(fetches, 1);

  // Atomic live-play with demote + cross-group favoritesOnly + saveSource gating.
  const firstId = String(cctv1.forms![0]!.values!.channel);
  const atomic = extensionPage(
    await live(userCtx, { channel: firstId, prefer: true, demote: altId, demoteTitle: 'CCTV1' }, 'live-play'),
  );
  assert.equal(atomic.playback!.url, 'http://8.8.8.8:8080/live/cctv1_good.m3u8');
  const afterAtomic = JSON.parse(atomic.outputs!.find((o) => o.title === '直播偏好')!.text);
  assert.ok(afterAtomic.demoted.includes(altId));
  assert.equal(afterAtomic.preferred.CCTV1, firstId);

  const favOnly = extensionPage(await live(userCtx, { favoritesOnly: true, limit: 200 }, 'live'));
  assert.equal(favOnly.sections![0]!.items.length, 1);
  assert.equal(favOnly.sections![0]!.items[0]!.title, 'CCTV1');

  await live(userCtx, { source: 'combined', saveSource: true }, 'live');
  await live(userCtx, { source: 'xc-live' }, 'live'); // without saveSource must not overwrite saved defaultSource
  const restored = extensionPage(await live(userCtx, {}, 'live'));
  assert.equal(JSON.parse(restored.outputs!.find((o) => o.title === '直播偏好')!.text).source, 'combined');
});

test('live TV splits TXT multi-URL lines, skips test videos and kwimgs spam, deduplicates variants, and demotes dead CCTV hosts', async () => {
  const live = createLiveTv(async (url) => ({
    url,
    response: message(
      [
        '🕘️更新时间,#genre#',
        '2026-12-06,https://cdn.example.test/time.m3u8',
        '地方台,#genre#',
        '地方1,http://8.8.8.8:8080/live/local1.m3u8',
        '央视,#genre#',
        '测试片,https://cdn.jsdelivr.net/gh/feiyang666999/testvideo/time/time.mp4',
        '湖南卫视,https://txmov2.a.kwimgs.com/upic/2023/01/26/clip.mp4',
        'CCTV-1,http://hlsztemgsplive.miguvideo.com:8080/live/cctv1.m3u8',
        'CCTV1,http://58.57.40.22:9901/tsfile/live/0001_1.m3u8#http://8.8.8.8:8080/live/cctv1.m3u8$LR•IPV4『线路1』',
        'CCTV1,http://cdn.example.test:80/live/cctv1.m3u8?',
        'CCTV1,http://cdn.example.test/live/cctv1.m3u8',
        'CCTV1,https://cdn.example.test/live/cctv1.m3u8',
        'CCTV-5+,https://myip.pdtvhd.com/Sports/streams/CCTV5pul.m3u8',
        'CCTV-5+,http://38.75.136.137:98/gslb/dsdqbv/cctv5p.m3u8',
      ].join('\n'),
    ),
  }));
  const page = extensionPage(await live(ctx, {}, 'live'));
  // CCTV group surfaces ahead of regional group; CCTV-1 and CCTV1 merge into one channel.
  assert.equal(page.sections![0]!.items.length, 3);
  const cctv1 = page.sections![0]!.items[0]!;
  assert.equal(cctv1.title, 'CCTV-1');
  // Deduplicated variants (https/http/:80/? on cdn.example.test collapse to 1 HTTPS line), plus bare IP + 2 demoted known-bad.
  assert.equal(cctv1.forms!.length, 4);
  assert.equal(cctv1.forms![0]!.values!.probe, 'https://cdn.example.test/live/cctv1.m3u8');
  assert.equal(cctv1.forms![1]!.values!.probe, 'http://8.8.8.8:8080/live/cctv1.m3u8');
  assert.match(cctv1.forms![2]!.submit, /标错/);
  assert.match(cctv1.forms![3]!.submit, /标错/);
  const cctv5p = page.sections![0]!.items[1]!;
  assert.equal(cctv5p.forms![0]!.values!.probe, 'http://38.75.136.137:98/gslb/dsdqbv/cctv5p.m3u8');
  assert.match(cctv5p.forms![1]!.submit, /标错/);
  assert.equal(page.sections![0]!.items[2]!.title, '地方1');
});

test('TVBox catalog preserves live UA, searchable flag, and type:1 JSON parses for parse:1 VOD rules', async () => {
  const load = createTvCatalog(async (url) => ({
    url,
    response: message(
      JSON.stringify({
        sites: [
          { key: 'a', name: 'CMS', type: 1, api: 'https://api.example.test/vod', searchable: 0 },
        ],
        lives: [{ name: '综合', url: 'http://8.8.8.8/iptv.php', ua: 'bingcha/1.1' }],
        parses: [
          { name: 'web', type: 0, url: 'https://web.example.test/?url=' },
          { name: 'json', type: 1, url: 'https://jx.example.test/api?url=' },
        ],
      }),
    ),
  }));
  const catalog = await load(['https://list.example.test/tv.json'], ctx.signal);
  assert.equal(catalog.rules[0]!.searchable, false);
  assert.equal(catalog.lives[0]!.ua, 'bingcha/1.1');
  assert.equal(catalog.parses?.length, 1);
  assert.equal(catalog.parses?.[0]!.url, 'https://jx.example.test/api?url=');

  const rule: TvRule = { id: 'rule-jx', name: 'JX', type: 'drpy', origin: 'https://source.example.test' };
  const run = async (_ctx: SourceContext, _rule: TvRule, method: string) =>
    method === 'play'
      ? { parse: 1, url: 'https://v.example.test/watch/1' }
      : { list: [{ vod_name: '测试剧', vod_play_from: '官源', vod_play_url: '第1集$ep1' }] };
  const resolved = await tvRulePage(
    ctx,
    rule,
    'play',
    { ref: '1', episode: 0 },
    run,
    catalog.parses,
    async (url) => ({
      url,
      response: Object.assign(
        Readable.from([JSON.stringify({ code: 200, url: 'https://cdn.example.test/resolved.m3u8' })]),
        { statusCode: 200, headers: { 'content-type': 'application/json' } },
      ) as IncomingMessage,
    }),
  );
  assert.equal(resolved.playback?.url, 'https://cdn.example.test/resolved.m3u8');
  assert.equal(
    parseLiveList('卫视,#genre#\n湖南卫视,http://satellitepull.cnr.cn/live/wx32hunws/playlist.m3u8\n', new URL('https://a.test/')).channels.length,
    0,
  );
});

test('custom live sources can be created, edited, force-refreshed, and deleted via live-pref', async () => {
  const store = new Map<string, string>();
  const userCtx: SourceContext = {
    ...ctx,
    storage: {
      get: async (k) => store.get(k),
      set: async (k, v) => void store.set(k, v),
      delete: async (k) => void store.delete(k),
    },
  };
  let version = 1;
  let fetchCount = 0;
  const live = createLiveTv(async (url) => {
    fetchCount++;
    return {
      url,
      response: message(`央视,#genre#\nCCTV${version},https://cdn.example.test/cctv${version}.m3u8\n`),
    };
  });

  // Create custom source
  const created = extensionPage(
    await live(userCtx, { op: 'save-source', name: '我的源', url: 'https://my.example.test/live.txt', makeDefault: true }, 'live-pref'),
  );
  const prefs1 = JSON.parse(created.outputs!.find((o) => o.title === '直播偏好')!.text);
  assert.equal(prefs1.customSources.length, 1);
  const customId = prefs1.customSources[0].id as string;
  assert.match(customId, /^custom-/);
  assert.equal(prefs1.source, customId);
  assert.equal(created.sections![0]!.items[0]!.title, 'CCTV1');

  // Force refresh fetches fresh content bypassing cache
  version = 2;
  const refreshed = extensionPage(await live(userCtx, { source: customId, refresh: true }, 'live'));
  assert.equal(refreshed.sections![0]!.items[0]!.title, 'CCTV2');
  assert.ok(fetchCount >= 2);

  // Edit custom source name
  const edited = extensionPage(
    await live(userCtx, { op: 'save-source', sourceId: customId, name: '新名称', url: 'https://my.example.test/live.txt' }, 'live-pref'),
  );
  const prefs2 = JSON.parse(edited.outputs!.find((o) => o.title === '直播偏好')!.text);
  assert.equal(prefs2.customSources[0].name, '新名称');

  // Delete custom source falls back cleanly to default
  const deleted = extensionPage(await live(userCtx, { op: 'delete-source', sourceId: customId, source: customId }, 'live-pref'));
  const prefs3 = JSON.parse(deleted.outputs!.find((o) => o.title === '直播偏好')!.text);
  assert.equal(prefs3.customSources.length, 0);
  assert.equal(prefs3.source, 'iptv');
});

test('live-pref writes prefs once per call and preserves concurrent favorites during save-source fetch', async () => {
  const store = new Map<string, string>();
  let writes = 0;
  const userCtx: SourceContext = {
    ...ctx,
    storage: {
      get: async (k) => store.get(k),
      set: async (k, v) => {
        writes++;
        store.set(k, v);
      },
      delete: async (k) => void store.delete(k),
    },
  };
  let releaseFetch!: () => void;
  const fetchGate = new Promise<void>((resolve) => {
    releaseFetch = resolve;
  });
  let firstCall = true;
  const live = createLiveTv(async (url) => {
    if (firstCall && url.href.includes('slow.example.test')) {
      firstCall = false;
      await fetchGate;
    }
    return {
      url,
      response: message('央视,#genre#\nCCTV1,https://cdn.example.test/cctv1.m3u8\n'),
    };
  });

  // Prime default source cache so concurrent favorite does not block on network.
  await live(userCtx, {}, 'live');
  const writesBefore = writes;

  const saving = live(
    userCtx,
    { op: 'save-source', name: '慢源', url: 'https://slow.example.test/live.txt' },
    'live-pref',
  );
  // While save-source is awaiting the remote URL, user toggles a favorite.
  await live(userCtx, { op: 'favorite', title: 'CCTV1' }, 'live-pref');
  assert.equal(writes - writesBefore, 1);

  releaseFetch();
  const saved = extensionPage(await saving);
  const prefs = JSON.parse(saved.outputs!.find((o) => o.title === '直播偏好')!.text);
  assert.deepEqual(prefs.favorites, ['CCTV1']);
  assert.equal(prefs.customSources.length, 1);
  assert.equal(writes - writesBefore, 2);
});
test('TVBox catalog classifies csp_XBPQ, csp_AppYsV2, non-vod tools/pan/live, and genuine Android spiders', async () => {
  const load = createTvCatalog(async (url) => {
    if (url.href === 'https://cfg.example.test/xbpq-remote.json') {
      return {
        url,
        response: message(JSON.stringify({ 主页url: 'https://remote-xbpq.example.test/', 分类url: 'https://remote-xbpq.example.test/list/{cateId}.html' })),
      };
    }
    return {
      url,
      response: message(
        JSON.stringify({
          sites: [
            { key: 'x1', name: 'XBPQ对象', type: 3, api: 'csp_XBPQ', ext: { 主页url: 'https://obj-xbpq.example.test/', 分类url: 'https://obj-xbpq.example.test/s/{cateId}-{catePg}.html;;ak' } },
            { key: 'x2', name: 'XBPQ字符串', type: 3, api: 'csp_xbpq', ext: '{"分类url":"https://str-xbpq.example.test/c/{cateId}.html"}' },
            { key: 'x3', name: 'XBPQ远程', type: 3, api: 'CSP_XBPQ', ext: 'https://cfg.example.test/xbpq-remote.json' },
            { key: 'x4', name: 'XBPQ私网拒绝', type: 3, api: 'csp_XBPQ', ext: { 主页url: 'http://127.0.0.1/vod' } },
            { key: 'a1', name: 'AppYs字符串', type: 3, api: 'csp_AppYsV2', ext: 'https://app1.example.test/api.php/app/' },
            { key: 'a2', name: 'AppYs对象url', type: 3, api: 'csp_appysv2', ext: { url: 'https://app2.example.test/api.php/app/' } },
            { key: 'a3', name: 'AppYs对象api', type: 3, api: 'CSP_APPYSV2', ext: { api: 'https://app3.example.test/api.php/app/' } },
            { key: 'a4', name: 'AppYs私网拒绝', type: 3, api: 'csp_AppYsV2', ext: 'http://127.0.0.1/api.php/app/' },
            { key: 'n1', name: '推送', type: 3, api: 'csp_PushAgent' },
            { key: 'n2', name: '配置中心', type: 3, api: 'csp_WexConfig' },
            { key: 'n3', name: 'AList网盘', type: 3, api: 'csp_AListGuard' },
            { key: 'n4', name: '专用直播', type: 3, api: 'csp_BiliLive' },
            { key: 'n5', name: '网盘搜索', type: 3, api: 'csp_PanSou' },
            { key: 'n6', name: '空白网盘', type: 3, api: 'csp_kongbai' },
            { key: 'n7', name: 'WEX网盘', type: 3, api: 'csp_ainewduoduo' },
            { key: 'n8', name: 'FTY非点播', type: 3, api: 'csp_doubao' },
            { key: 'u1', name: '未知安卓爬虫', type: 3, api: 'csp_CustomAndroidSpider' },
          ],
        }),
      ),
    };
  });

  const catalog = await load(['https://cfg.example.test/tv.json'], ctx.signal);
  const byName = new Map(catalog.rules.map((r) => [r.name, r]));

  assert.equal(byName.get('XBPQ对象')!.type, 'xbpq');
  assert.equal(byName.get('XBPQ对象')!.category, 'supported');
  assert.equal(byName.get('XBPQ对象')!.origin, 'https://obj-xbpq.example.test');
  assert.ok(byName.get('XBPQ对象')!.xbpqConfig);

  assert.equal(byName.get('XBPQ字符串')!.type, 'xbpq');
  assert.equal(byName.get('XBPQ字符串')!.category, 'supported');
  assert.equal(byName.get('XBPQ字符串')!.origin, 'https://str-xbpq.example.test');

  assert.equal(byName.get('XBPQ远程')!.type, 'xbpq');
  assert.equal(byName.get('XBPQ远程')!.category, 'supported');
  assert.equal(byName.get('XBPQ远程')!.origin, 'https://remote-xbpq.example.test');

  assert.equal(byName.get('XBPQ私网拒绝')!.type, 'unsupported');
  assert.equal(byName.get('XBPQ私网拒绝')!.category, 'unsupported');

  assert.equal(byName.get('AppYs字符串')!.type, 'appysv2');
  assert.equal(byName.get('AppYs字符串')!.category, 'supported');
  assert.equal(byName.get('AppYs字符串')!.appYsBaseUrl, 'https://app1.example.test/api.php/app/');

  assert.equal(byName.get('AppYs对象url')!.type, 'appysv2');
  assert.equal(byName.get('AppYs对象url')!.appYsBaseUrl, 'https://app2.example.test/api.php/app/');

  assert.equal(byName.get('AppYs对象api')!.type, 'appysv2');
  assert.equal(byName.get('AppYs对象api')!.appYsBaseUrl, 'https://app3.example.test/api.php/app/');

  assert.equal(byName.get('AppYs私网拒绝')!.type, 'unsupported');
  assert.equal(byName.get('AppYs私网拒绝')!.category, 'unsupported');

  for (const name of ['推送', '配置中心', 'AList网盘', '专用直播', '网盘搜索', '空白网盘', 'WEX网盘', 'FTY非点播']) {
    const rule = byName.get(name)!;
    assert.equal(rule.category, 'non-vod', `${name} should be non-vod`);
    assert.equal(rule.type, 'unsupported');
    assert.doesNotMatch(rule.reason!, /安卓爬虫尚未移植|规则版本不兼容/);
  }

  const unknown = byName.get('未知安卓爬虫')!;
  assert.equal(unknown.category, 'unsupported');
  assert.equal(unknown.reason, '安卓爬虫尚未移植到 Web');
});

test('loadTvCatalog forceRefresh bypasses memory and disk caches', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const cacheDir = await mkdtemp(join(tmpdir(), 'reader-tv-refresh-'));
  try {
    let version = 1;
    let fetches = 0;
    const load = createTvCatalog(async (url) => {
      fetches++;
      return {
        url,
        response: message(
          JSON.stringify({
            sites: [{ key: 's', name: `源V${version}`, type: 1, api: `https://v${version}.example.test/vod` }],
          }),
        ),
      };
    }, cacheDir);

    const first = await load(['https://cfg.example.test/tv.json'], ctx.signal);
    assert.equal(first.rules[0]!.name, '源V1');
    assert.equal(fetches, 1);

    version = 2;
    const cached = await load(['https://cfg.example.test/tv.json'], ctx.signal);
    assert.equal(cached.rules[0]!.name, '源V1');
    assert.equal(fetches, 1);

    const refreshed = await load(['https://cfg.example.test/tv.json'], ctx.signal, { forceRefresh: true });
    assert.equal(refreshed.rules[0]!.name, '源V2');
    assert.equal(fetches, 2);
  } finally {
    await rm(cacheDir, { recursive: true, force: true });
  }
});
test('config imports resolve relative site.ext JSON, reject media site.ext, and forceRefresh keeps old cache on upstream failure', async () => {
  let failAll = false;
  const load = createTvCatalog(async (url) => {
    if (failAll) {
      return {
        url,
        response: Object.assign(Readable.from(['down']), {
          statusCode: 503,
          headers: { 'content-type': 'text/plain' },
        }) as IncomingMessage,
      };
    }
    if (url.href === 'https://cfg.example.test/sub/xbpq.json') {
      return {
        url,
        response: message(JSON.stringify({ 主页url: 'https://rel-ext.example.test', 分类url: '/list/{cateId}.html' })),
      };
    }
    if (url.href === 'https://cfg.example.test/sub/media.json') {
      return {
        url,
        response: Object.assign(Readable.from(['fake-mp4']), {
          statusCode: 200,
          headers: { 'content-type': 'video/mp4' },
        }) as IncomingMessage,
      };
    }
    return {
      url,
      response: message(
        JSON.stringify({
          sites: [
            { key: 'rel', name: '相对ext', type: 3, api: 'csp_XBPQ', ext: './xbpq.json' },
            { key: 'med', name: '媒体ext', type: 3, api: 'csp_XBPQ', ext: './media.json' },
          ],
        }),
      ),
    };
  });

  const first = await load(['https://cfg.example.test/sub/tv.json'], ctx.signal);
  assert.equal(first.rules.find((r) => r.name === '相对ext')!.type, 'xbpq');
  assert.equal(first.rules.find((r) => r.name === '相对ext')!.origin, 'https://rel-ext.example.test');
  assert.equal(first.rules.find((r) => r.name === '媒体ext')!.type, 'unsupported');

  failAll = true;
  const preserved = await load(['https://cfg.example.test/sub/tv.json'], ctx.signal, { forceRefresh: true });
  assert.equal(preserved.configCount, 1);
  assert.equal(preserved.rules.length, 2);
});
test('live TV sorts CCTV numerically, satellite channels by zh-CN pinyin with quality variants adjacent, and preserves non-CCTV/satellite order', async () => {
  const live = createLiveTv(async (url) => ({
    url,
    response: message(
      [
        '央卫,#genre#',
        '浙江卫视,https://cdn.example.test/zj.m3u8',
        'CCTV-10,https://cdn.example.test/c10.m3u8',
        'CCTV第一剧场,https://cdn.example.test/cfirst.m3u8',
        '湖南卫视,https://cdn.example.test/hn.m3u8',
        'CCTV-2,https://cdn.example.test/c2.m3u8',
        '北京卫视4K,https://cdn.example.test/bj4k.m3u8',
        'CCTV-5+,https://cdn.example.test/c5p.m3u8',
        'CCTV1综合,https://cdn.example.test/c1zh.m3u8',
        'CCTV1,https://cdn.example.test/c1.m3u8',
        '北京卫视,https://cdn.example.test/bj.m3u8',
        'CCTV5,https://cdn.example.test/c5.m3u8',
        '安徽卫视,https://cdn.example.test/ah.m3u8',
        '电影轮播,#genre#',
        '港片经典,https://cdn.example.test/m1.m3u8',
        '动作大片,https://cdn.example.test/m2.m3u8',
        '科幻精选,https://cdn.example.test/m3.m3u8',
      ].join('\n'),
    ),
  }));

  const page = extensionPage(await live(ctx, {}, 'live'));
  const titles = page.sections![0]!.items.map((item) => item.title);
  assert.deepEqual(titles, [
    'CCTV1',
    'CCTV1综合',
    'CCTV-2',
    'CCTV5',
    'CCTV-5+',
    'CCTV-10',
    'CCTV第一剧场',
    '安徽卫视',
    '北京卫视',
    '北京卫视4K',
    '湖南卫视',
    '浙江卫视',
    '港片经典',
    '动作大片',
    '科幻精选',
  ]);
});
