import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { createTvProvider } from '../src/sources/tv.ts';
import { extensionPage } from '../src/sources/extensions.ts';
import type { SourceContext } from '../src/sources/types.ts';
import { publicHttpUrl, readPublicText } from '../src/sources/public-http.ts';
import { decodeTvText } from '../src/tv/runtime.ts';
import { pruneTvDiskCache } from '../src/tv/config.ts';

function response(body: string, type = 'application/json') {
  return Object.assign(Readable.from([body]), {
    statusCode: 200,
    headers: { 'content-type': type },
  }) as IncomingMessage;
}
function context(userId = 'one'): SourceContext {
  const store = new Map<string, unknown>();
  return {
    userId,
    instance: { id: 'tv', pluginId: 'reader.tv', sourceType: 'video-tv', name: 'TV', config: {}, enabled: true },
    signal: AbortSignal.timeout(5000),
    storage: {
      get: async (k) => store.get(k),
      set: async (k, v) => {
        store.set(k, v);
      },
      delete: async (k) => {
        store.delete(k);
      },
    },
  };
}

test('文采 signs metadata requests, scopes device state, and resolves an episode without reading media', async () => {
  const requests: URL[] = [],
    devices = new Set<string>();
  const provider = createTvProvider({
    open: async (url, headers) => {
      assert.equal(url.origin, 'https://www.sizhengxt.com');
      assert.ok(url.pathname.startsWith('/api/mw-movie/anonymous/'));
      requests.push(url);
      devices.add(headers.deviceid!);
      const params = [...url.searchParams.keys()]
        .sort()
        .map((k) => k + '=' + url.searchParams.get(k))
        .join('&');
      const md5 = createHash('md5')
        .update((params ? params + '&' : '') + 'key=cb808529bae6b6be45ecfab29a4889bc&t=' + headers.t)
        .digest('hex');
      assert.equal(headers.sign, createHash('sha1').update(md5).digest('hex'));
      const data = url.pathname.endsWith('searchByWord')
        ? { result: { list: [{ vodId: '17', vodName: '样片' }] } }
        : url.pathname.endsWith('/detail')
          ? { vodName: '样片', episodeList: [{ nid: '3', name: '第一集' }] }
          : { list: [{ url: 'https://cdn.example.test/master.m3u8?token=keep' }] };
      return { url, response: response(JSON.stringify({ data })) };
    },
  });
  const ctx = context(),
    page = provider.page!;
  const found = extensionPage(await page(ctx, 'tv', 'search', { site: 'wencai', query: '样片' }));
  const values = found.sections![0]!.items[0]!.forms![0]!.values!;
  const detail = extensionPage(await page(ctx, 'tv', 'episodes', values));
  const playValues = detail.sections![0]!.items[0]!.forms![0]!.values!;
  const play = extensionPage(await page(ctx, 'tv', 'play', playValues));
  assert.equal(play.playback!.url, 'https://cdn.example.test/master.m3u8?token=keep');
  assert.ok(play.playback!.headers?.Referer);
  assert.equal(devices.size, 1);
  await page(context('two'), 'tv', 'search', { site: 'wencai', query: '样片' });
  assert.equal(devices.size, 2);
  assert.equal(
    requests.some((u) => /\.m3u8|\.mp4/.test(u.pathname)),
    false,
  );
  await assert.rejects(page(ctx, 'tv', 'play', { ...playValues, episode: -1 }));
  await assert.rejects(page(ctx, 'tv', 'episodes', { site: 'wencai', ref: 'https://localhost/private' }));
});

test('比特 parses cards and episodes, skips VIP entries, and resolves signed playback metadata', async () => {
  const requested: URL[] = [];
  const provider = createTvProvider({
    open: async (url) => {
      requested.push(url);
      const body =
        url.pathname === '/search'
          ? `<div class="group relative"><a href="/play/film"><img class="object-cover" alt="样片"></a></div><div class="group relative"><a href="/play/vip"><img class="object-cover" alt="VIP样片"></a><span>VIP</span></div>`
          : url.pathname === '/play/film'
            ? `<h1>样片</h1><nav id="navbar" x-data="userlink:'0',"></nav><div style="display:block"><a href="/play/film" @click.prevent="handleEpisodeClick(event, '12')"><span x-show="true">第一集</span></a></div>`
            : JSON.stringify({ data: { quality_urls: [{ url: 'https://cdn.example.test/movie.mp4' }] } });
      return { url, response: response(body, url.pathname === '/video/play' ? 'application/json' : 'text/html') };
    },
  });
  const ctx = context(),
    page = provider.page!;
  const found = extensionPage(await page(ctx, 'tv', 'search', { query: '样片', site: 'bttwoo' }));
  assert.equal(found.sections![0]!.items.length, 1);
  const detail = await page(ctx, 'tv', 'episodes', found.sections![0]!.items[0]!.forms![0]!.values!);
  assert.equal(detail.sections![0]!.items[0]!.title, '第一集');
  const play = await page(ctx, 'tv', 'play', detail.sections![0]!.items[0]!.forms![0]!.values!);
  assert.equal(play.playback!.url, 'https://cdn.example.test/movie.mp4');
  assert.equal(requested.at(-1)!.pathname, '/video/play');
  assert.equal(requested.at(-1)!.searchParams.get('p'), '12');
  assert.match(requested.at(-1)!.searchParams.get('s')!, /^[a-f0-9]{32}$/);
  await assert.rejects(page(ctx, 'tv', 'episodes', { site: 'bttwoo', ref: 'https://evil.example/private' }));
  await assert.rejects(page(ctx, 'tv', 'search', { query: 'x', site: '__proto__' }));
});

test('TV metadata refuses media responses, oversized bodies and source verification challenges', async () => {
  for (const [body, type] of [
    ['media', 'video/mp4'],
    ['x'.repeat(2 * 1024 * 1024 + 1), 'text/html'],
    ['verify you are human', 'text/html'],
  ]) {
    const provider = createTvProvider({ open: async (url) => ({ url, response: response(body!, type!) }) });
    await assert.rejects(provider.page!(context(), 'tv', 'episodes', { site: 'bttwoo', ref: '/play/test' }));
  }
  await assert.rejects(readPublicText(response('too long'), 3));
  for (const url of [
    'http://127.0.0.1/x',
    'http://localhost/x',
    'http://user:pass@example.test/x',
    'file:///etc/passwd',
  ])
    assert.throws(() => publicHttpUrl(url));
});

test('metadata decompression limits the expanded body', async () => {
  const compressed = (body: string) =>
    Object.assign(Readable.from([gzipSync(body)]), {
      statusCode: 200,
      headers: { 'content-encoding': 'gzip' },
    }) as IncomingMessage;
  assert.equal(await readPublicText(compressed('metadata')), 'metadata');
  await assert.rejects(readPublicText(compressed('x'.repeat(10000)), 100));
});

test('decodeTvText strips quoted charsets and falls back to utf-8 on unknown encodings', () => {
  const utf8 = Buffer.from('你好世界', 'utf8');
  assert.equal(decodeTvText(utf8, 'text/html; charset="utf-8"'), '你好世界');
  assert.equal(decodeTvText(utf8, "text/html; charset='utf-8'"), '你好世界');
  assert.equal(decodeTvText(utf8, 'text/html; charset="not-a-real-charset"'), '你好世界');
});

test('pruneTvDiskCache deletes only oldest excess files matching prefix and keeps .tmp and other prefixes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'reader-tv-cache-'));
  try {
    const names = ['catalog-1.json', 'catalog-2.json', 'catalog-3.json', 'catalog-4.json'];
    for (let i = 0; i < names.length; i += 1) {
      const file = join(dir, names[i]!);
      await writeFile(file, '{}');
      const ts = new Date(1_700_000_000_000 + i * 10_000);
      await utimes(file, ts, ts);
    }
    await writeFile(join(dir, 'catalog-inflight.json.tmp'), '{}');
    await writeFile(join(dir, 'live-other.json'), '{}');

    await pruneTvDiskCache(dir, 'catalog-', 2);
    const remaining = (await readdir(dir)).sort();
    assert.deepEqual(remaining, [
      'catalog-3.json',
      'catalog-4.json',
      'catalog-inflight.json.tmp',
      'live-other.json',
    ]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test('TV page emits 来源状态 summary with category breakdown and supports refresh-config', async () => {
  let version = 1;
  const provider = createTvProvider({
    open: async (url) => ({
      url,
      response: response(
        JSON.stringify({
          sites: [
            { key: 'cms', name: `CMS-${version}`, type: 1, api: `https://cms${version}.example.test/vod` },
            { key: 'xbpq', name: 'XBPQ源', type: 3, api: 'csp_XBPQ', ext: { 主页url: 'https://xbpq.example.test/' } },
            { key: 'app', name: 'AppYs源', type: 3, api: 'csp_AppYsV2', ext: 'https://app.example.test/api.php/app/' },
            { key: 'push', name: '推送', type: 3, api: 'csp_Push' },
            { key: 'unk', name: '未移植', type: 3, api: 'csp_UnknownSpider' },
          ],
        }),
      ),
    }),
  });
  const ctx = context();
  ctx.instance.config = { configUrls: ['https://cfg.example.test/tv.json'] };

  const initial = extensionPage(await provider.page!(ctx, 'tv', undefined, {}));
  const status1 = JSON.parse(initial.outputs!.find((o) => o.title === '来源状态')!.text);
  assert.deepEqual(status1.summary, {
    total: 5,
    supported: 3,
    nonVod: 1,
    unsupported: 1,
    byType: { 'cms-json': 1, xbpq: 1, appysv2: 1, unsupported: 2 },
  });
  assert.equal(status1.rules.find((r: any) => r.name === '推送').category, 'non-vod');
  assert.equal(status1.rules.find((r: any) => r.name === '未移植').category, 'unsupported');
  assert.equal(status1.rules.find((r: any) => r.name === 'CMS-1').category, 'supported');

  version = 2;
  const refreshed = extensionPage(await provider.page!(ctx, 'tv', 'refresh-config', {}));
  const status2 = JSON.parse(refreshed.outputs!.find((o) => o.title === '来源状态')!.text);
  assert.equal(status2.rules[0].name, 'CMS-2');
  assert.equal(status2.summary.total, 5);
});

test('TV probe concurrently checks builtin and adapted VOD sources via metadata-only discover', async () => {
  let inflight = 0;
  let maxInflight = 0;
  const requested: string[] = [];
  const cmsSites = Array.from({ length: 8 }, (_, i) => ({
    key: `cms-${i}`,
    name: `CMS源${i}`,
    type: 1,
    api: `https://cms${i}.example.test/vod`,
  }));
  const provider = createTvProvider({
    open: async (url) => {
      requested.push(url.href);
      if (url.href === 'https://cfg.example.test/probe.json') {
        return { url, response: response(JSON.stringify({ sites: cmsSites })) };
      }
      inflight++;
      maxInflight = Math.max(maxInflight, inflight);
      await new Promise((r) => setTimeout(r, 15));
      try {
        if (url.origin === 'https://www.bttwo.life') {
          return {
            url,
            response: response(
              '<div data-vod-id="1"><a href="/play/p1"><img class="object-cover" alt="比特样片"></a></div>',
              'text/html',
            ),
          };
        }
        if (url.origin === 'https://www.sizhengxt.com') {
          return {
            url,
            response: response(JSON.stringify({ data: { list: [{ vodId: '1', vodName: '文采样片' }] } })),
          };
        }
        if (url.hostname === 'cms0.example.test') {
          return {
            url,
            response: Object.assign(Readable.from(['error']), {
              statusCode: 502,
              headers: { 'content-type': 'text/plain' },
            }) as IncomingMessage,
          };
        }
        return {
          url,
          response: response(JSON.stringify({ list: [{ vod_id: '10', vod_name: '测试剧' }] })),
        };
      } finally {
        inflight--;
      }
    },
  });
  const ctx = context();
  ctx.instance.config = { configUrls: ['https://cfg.example.test/probe.json'] };

  const probed = extensionPage(await provider.page!(ctx, 'tv', 'probe', {}));
  const out = probed.outputs!.find((o) => o.title === '测活结果');
  assert.ok(out);
  const data = JSON.parse(out!.text);
  assert.equal(typeof data.checkedAt, 'string');
  assert.equal(data.total, 10);
  assert.equal(data.okCount, 9);
  assert.equal(data.results.length, 10);
  assert.ok(maxInflight <= 6, `max concurrency ${maxInflight} should be <= 6`);
  const failed = data.results.find((r: any) => r.name === 'CMS源0');
  assert.equal(failed.ok, false);
  assert.equal(failed.count, 0);
  assert.ok(failed.error);
  const bt = data.results.find((r: any) => r.id === 'bttwoo');
  assert.equal(bt.ok, true);
  assert.equal(bt.count, 1);
  assert.equal(typeof bt.latencyMs, 'number');
  assert.equal(requested.some((u) => /\.m3u8|\.mp4|\/video\/play|episode\/url/.test(u)), false);
});
test('TV probe caps drpy worker concurrency at 3 to avoid 429 and passes empty category for xbpq/appysv2', async () => {
  let drpyInflight = 0;
  let maxDrpyInflight = 0;
  const xbpqRequested: string[] = [];
  const drpyRules = Array.from({ length: 6 }, (_, i) => ({
    id: `rule-drpy-${i}`,
    name: `DRPY源${i}`,
    type: 'drpy' as const,
    category: 'supported' as const,
    origin: `https://drpy${i}.example.test`,
  }));
  const xbpqRule = {
    id: 'rule-xbpq-firstcat',
    name: 'XBPQ首分类',
    type: 'xbpq' as const,
    category: 'supported' as const,
    origin: 'https://xbpq.example.test',
    xbpqConfig: {
      主页url: 'https://xbpq.example.test',
      分类: '热门$99#电影$1',
      分类url: '/list/{cateId}-{catePg}.html',
      数组: '<li class="v">&&</li>',
      标题: 'title="&&"',
      链接: 'href="&&"',
    },
  };
  const provider = createTvProvider({
    loadCatalog: async () => ({
      rules: [...drpyRules, xbpqRule],
      lives: [],
      parses: [],
      errors: [],
      configCount: 1,
    }),
    runRule: async () => {
      drpyInflight++;
      maxDrpyInflight = Math.max(maxDrpyInflight, drpyInflight);
      if (drpyInflight > 5) throw new Error('429 worker limit exceeded');
      await new Promise((r) => setTimeout(r, 20));
      drpyInflight--;
      return { list: [{ vod_id: '1', vod_name: '剧集' }] };
    },
    open: async (url) => {
      if (url.origin === 'https://xbpq.example.test') {
        xbpqRequested.push(url.href);
        return { url, response: response('<li class="v"><a href="/d/1" title="热片"></a></li>', 'text/html') };
      }
      if (url.origin === 'https://www.bttwo.life') {
        return { url, response: response('<div data-vod-id="1"><a href="/play/p1"><img class="object-cover" alt="B"></a></div>', 'text/html') };
      }
      return { url, response: response(JSON.stringify({ data: { list: [{ vodId: '1', vodName: 'W' }] } })) };
    },
  });

  const probed = extensionPage(await provider.page!(context(), 'tv', 'probe', {}));
  const data = JSON.parse(probed.outputs!.find((o) => o.title === '测活结果')!.text);
  assert.equal(data.total, 9);
  assert.equal(data.okCount, 9);
  assert.ok(maxDrpyInflight <= 3, `drpy concurrency ${maxDrpyInflight} must be <= 3`);
  assert.deepEqual(xbpqRequested, ['https://xbpq.example.test/list/99-1.html']);
});

test('TV 来源状态 stays under 65536 chars for 650+ rules, omits non-vod reason, prioritizes supported, and sets truncated', async () => {
  const sites = [
    ...Array.from({ length: 400 }, (_, i) => ({
      key: `pan-${i}`,
      name: `网盘源-${i}-${'超长名称'.repeat(4)}`,
      type: 3,
      api: `csp_PanSou_${i}`,
    })),
    ...Array.from({ length: 200 }, (_, i) => ({
      key: `unk-${i}`,
      name: `安卓源-${i}-${'超长名称'.repeat(4)}`,
      type: 3,
      api: `csp_Unknown_${i}`,
    })),
    ...Array.from({ length: 50 }, (_, i) => ({
      key: `cms-${i}`,
      name: `已适配CMS-${i}`,
      type: 1,
      api: `https://cms${i}.example.test/vod`,
    })),
  ];
  const provider = createTvProvider({
    open: async (url) => ({
      url,
      response: response(JSON.stringify({ sites: url.pathname.endsWith('1.json') ? sites.slice(0, 350) : sites.slice(350) })),
    }),
  });
  const ctx = context();
  ctx.instance.config = { configUrls: ['https://cfg.example.test/huge1.json', 'https://cfg.example.test/huge2.json'] };

  const page = extensionPage(await provider.page!(ctx, 'tv', undefined, {}));
  const raw = page.outputs!.find((o) => o.title === '来源状态')!.text;
  assert.ok(raw.length <= 60_000, `status JSON length ${raw.length} should be <= 60000`);
  const parsed = JSON.parse(raw);
  assert.equal(parsed.truncated, true);
  assert.equal(parsed.summary.total, 650);
  assert.equal(parsed.summary.supported, 50);
  assert.equal(parsed.summary.nonVod, 400);
  assert.equal(parsed.summary.unsupported, 200);
  // All 50 supported rules come first
  assert.equal(parsed.rules.slice(0, 50).every((r: any) => r.category === 'supported'), true);
  // Non-vod rules (if any fit) omit reason
  for (const r of parsed.rules) {
    if (r.category === 'non-vod') assert.equal(r.reason, undefined);
  }
});

test('aggregate TV search visits every configured rule once despite first-round failures', async () => {
  const seen: string[] = [];
  const sites = Array.from({ length: 8 }, (_, i) => ({
    key: 'cms-' + i, name: 'CMS' + i, type: 1, api: 'https://cms' + i + '.example.test/vod',
  }));
  const provider = createTvProvider({
    open: async (url) => {
      if (url.hostname === 'cfg.example.test') return { url, response: response(JSON.stringify({ sites })) };
      if (url.hostname.startsWith('cms')) seen.push(url.hostname);
      if (url.hostname === 'cms0.example.test') throw new Error('source offline');
      return { url, response: response(JSON.stringify({ list: [] })) };
    },
  });
  const ctx = context();
  ctx.instance.config = { configUrls: ['https://cfg.example.test/search.json'] };
  const first = await provider.page!(ctx, 'tv', 'search', { query: '测试' });
  const continuation = first.forms![0]!.values!;
  assert.equal(continuation.round, 1);
  assert.ok(continuation.catalogVersion);
  await provider.page!(ctx, 'tv', 'search', continuation);
  await assert.rejects(provider.page!(ctx, 'tv', 'search', { ...continuation, catalogVersion: 'stale' }), /重新搜索/);
  assert.deepEqual(seen.sort(), sites.map((site) => new URL(site.api).hostname));
});
