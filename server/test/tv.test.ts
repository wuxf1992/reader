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
