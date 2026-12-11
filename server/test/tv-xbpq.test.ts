import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import type { SourceContext } from '../src/sources/types.ts';
import {
  appYsV2Discover,
  appYsV2Episodes,
  appYsV2Play,
  appYsV2Search,
  parseXbpqRule,
  xbpqDiscover,
  xbpqEpisodes,
  xbpqPlay,
  xbpqSearch,
} from '../src/tv/xbpq.ts';
import { tvRulePage } from '../src/tv/pages.ts';
import type { TvRule } from '../src/tv/config.ts';

function mockResponse(body: string, contentType = 'text/html; charset=utf-8', statusCode = 200): IncomingMessage {
  return Object.assign(Readable.from([body]), {
    statusCode,
    headers: { 'content-type': contentType },
  }) as IncomingMessage;
}

function makeCtx(): SourceContext {
  return {
    userId: 'u1',
    instance: { id: 'tv', pluginId: 'reader.tv', sourceType: 'video-tv', name: 'TV', config: {}, enabled: true },
    signal: AbortSignal.timeout(5000),
  };
}

test('parseXbpqRule accepts valid public http(s) rules and rejects invalid or private SSRF URLs', () => {
  const valid = parseXbpqRule({
    主页url: 'https://vod.example.test/',
    分类url: 'https://vod.example.test/show/{cateId}-{catePg}.html',
    搜索url: 'https://vod.example.test/search?wd={wd}&pg={pg}',
  });
  assert.ok(valid);
  assert.ok(parseXbpqRule(JSON.stringify({ 搜索url: 'https://vod.example.test/s?q={wd};post;k={wd}' })));

  assert.equal(parseXbpqRule({ 数组: '<li>&&</li>' }), null);
  assert.equal(parseXbpqRule('not json'), null);
  assert.equal(parseXbpqRule({ 主页url: 'http://127.0.0.1:8080/' }), null);
  assert.equal(parseXbpqRule({ 分类url: 'http://localhost/show/{cateId}.html' }), null);
  assert.equal(parseXbpqRule({ 搜索url: 'http://192.168.1.5/search?wd={wd}' }), null);
  assert.equal(parseXbpqRule({ 主页url: 'file:///etc/passwd' }), null);
  assert.equal(parseXbpqRule({ 主页url: 'https://vod.example.test/', 搜索url: 'http://10.0.0.1/s?q={wd}' }), null);
});

test('xbpq discover, search, episodes, and direct/jump playback via tvRulePage without proxying media', async () => {
  const requested: string[] = [];
  const rule: TvRule = {
    id: 'rule-xbpq-demo',
    name: '演示XBPQ',
    type: 'xbpq',
    origin: 'https://vod.example.test',
    xbpqConfig: {
      主页url: 'https://vod.example.test/',
      分类: '电影$1#剧集$2#动漫$4',
      分类url: 'https://vod.example.test/list/{cateId}-{catePg}.html',
      数组: '<li class="card">&&</li>',
      标题: 'title="&&"',
      链接: 'href="&&"',
      图片: 'data-src="&&"',
      副标题: '<span class="note">&&</span>',
      搜索url: 'https://vod.example.test/search?wd={wd}&pg={pg}',
      搜索数组: '<div class="search-item">&&</div>',
      线路数组: '<div class="tab">&&</div>',
      线路标题: '<span>&&</span>',
      播放数组: '<ul class="playlist">&&</ul>',
      播放列表: '<a&&</a>',
      播放标题: '>&&<',
      播放链接: 'href="&&"',
      免嗅: '1',
      跳转播放链接: 'const playUrl = "&&";',
    },
  };

  const open = async (url: URL) => {
    requested.push(url.href);
    if (url.pathname === '/list/4-1.html') {
      return {
        url,
        response: mockResponse(
          '<li class="card"><a href="/detail/101" title="星际&amp;迷航"><img data-src="/img/101.jpg"><span class="note">HD</span></a></li>',
        ),
      };
    }
    if (url.pathname === '/search') {
      assert.equal(url.searchParams.get('wd'), '三体');
      return {
        url,
        response: mockResponse(
          '<div class="search-item"><a href="/detail/202" title="三体"><img data-src="https://img.example.test/202.jpg"><span class="note">更新至10集</span></a></div>',
        ),
      };
    }
    if (url.pathname === '/detail/202') {
      return {
        url,
        response: mockResponse(
          '<h1>三体</h1>' +
            '<div class="tab"><span>直连线路</span></div><div class="tab"><span>跳转线路</span></div>' +
            '<ul class="playlist"><a href="https://cdn.example.test/santi-1.m3u8">第1集</a></ul>' +
            '<ul class="playlist"><a href="/play/202-1.html">第1集</a></ul>',
        ),
      };
    }
    if (url.pathname === '/play/202-1.html') {
      return {
        url,
        response: mockResponse('<script>const playUrl = "https://cdn.example.test/jump/santi.m3u8?token=ok";</script>'),
      };
    }
    throw new Error('Unexpected URL: ' + url.href);
  };

  const ctx = makeCtx();
  // Discover with animation mapped to 动漫$4
  const disc = await tvRulePage(ctx, rule, 'discover', { site: rule.id, category: 'animation', page: 1 }, undefined, [], open);
  assert.equal(disc.sections?.[0]?.items.length, 1);
  assert.equal(disc.sections?.[0]?.items[0]?.title, '星际&迷航');
  assert.equal(disc.sections?.[0]?.items[0]?.poster, 'https://vod.example.test/img/101.jpg');

  // Search
  const found = await tvRulePage(ctx, rule, 'search', { site: rule.id, query: '三体', page: 1 }, undefined, [], open);
  assert.equal(found.sections?.[0]?.items[0]?.title, '三体');
  const ref = String(found.sections?.[0]?.items[0]?.forms?.[0]?.values?.ref);
  assert.equal(ref, 'https://vod.example.test/detail/202');

  // Episodes
  const eps = await tvRulePage(ctx, rule, 'episodes', { site: rule.id, ref }, undefined, [], open);
  assert.equal(eps.title, '三体');
  assert.equal(eps.sections?.[0]?.items.length, 2);
  assert.equal(eps.sections?.[0]?.items[0]?.description, '直连线路');
  assert.equal(eps.sections?.[0]?.items[1]?.description, '跳转线路');

  // Play episode 0 (direct m3u8, never fetched by server)
  const playDirect = await tvRulePage(ctx, rule, 'play', { site: rule.id, ref, episode: 0 }, undefined, [], open);
  assert.equal(playDirect.playback?.url, 'https://cdn.example.test/santi-1.m3u8');
  assert.equal(playDirect.playback?.kind, 'hls');

  // Play episode 1 (jump extraction from HTML)
  const playJump = await tvRulePage(ctx, rule, 'play', { site: rule.id, ref, episode: 1 }, undefined, [], open);
  assert.equal(playJump.playback?.url, 'https://cdn.example.test/jump/santi.m3u8?token=ok');
  assert.equal(
    requested.some((u) => u.includes('.m3u8')),
    false,
  );
});

test('appYsV2 discover, search, episodes, direct play, and parse:1 fallback via tvRulePage', async () => {
  const requested: string[] = [];
  const rule: TvRule = {
    id: 'rule-appys-demo',
    name: '演示AppYsV2',
    type: 'appysv2',
    origin: 'https://api.example.test',
    appYsBaseUrl: 'https://api.example.test/api.php/app',
  };

  const open = async (url: URL) => {
    requested.push(url.href);
    if (url.pathname === '/api.php/app/nav') {
      return {
        url,
        response: mockResponse(
          JSON.stringify({ code: 1, list: [{ type_id: 1, type_name: '电影' }, { type_id: 4, type_name: '动漫' }] }),
          'application/json',
        ),
      };
    }
    if (url.pathname === '/api.php/app/video') {
      assert.equal(url.searchParams.get('tid'), '4');
      assert.equal(url.searchParams.get('pg'), '1');
      return {
        url,
        response: mockResponse(
          JSON.stringify({
            code: 1,
            page: 1,
            pagecount: 3,
            list: [{ vod_id: 88, vod_name: '灵笼', vod_pic: 'https://img.example.test/88.jpg', vod_remarks: '完结' }],
          }),
          'application/json',
        ),
      };
    }
    if (url.pathname === '/api.php/app/search') {
      assert.equal(url.searchParams.get('text'), '灵笼');
      return {
        url,
        response: mockResponse(
          JSON.stringify({ code: 1, list: [{ vod_id: 88, vod_name: '灵笼', vod_remarks: '完结' }] }),
          'application/json',
        ),
      };
    }
    if (url.pathname === '/api.php/app/video_detail') {
      assert.equal(url.searchParams.get('id'), '88');
      return {
        url,
        response: mockResponse(
          JSON.stringify({
            code: 1,
            data: {
              vod_id: 88,
              vod_name: '灵笼',
              vod_url_with_player: [
                { name: '直连MP4', url: '第1集$https://cdn.example.test/ll-1.mp4' },
                { name: '解析线路', url: '第1集$https://v.example.test/watch/88' },
              ],
            },
          }),
          'application/json',
        ),
      };
    }
    if (url.origin === 'https://jx.example.test') {
      return {
        url,
        response: mockResponse(
          JSON.stringify({ url: 'https://cdn.example.test/parsed/ll-1.m3u8', header: { Referer: 'https://v.example.test/' } }),
          'application/json',
        ),
      };
    }
    throw new Error('Unexpected URL: ' + url.href);
  };

  const ctx = makeCtx();
  const disc = await tvRulePage(ctx, rule, 'discover', { site: rule.id, category: 'animation', page: 1 }, undefined, [], open);
  assert.equal(disc.sections?.[0]?.items[0]?.title, '灵笼');
  assert.equal(disc.forms.length, 1); // next page

  const searched = await appYsV2Search(rule, '灵笼', { open });
  assert.equal(searched.list[0].vod_id, '88');

  // Direct MP4 play
  const playMp4 = await tvRulePage(ctx, rule, 'play', { site: rule.id, ref: '88', episode: 0 }, undefined, [], open);
  assert.equal(playMp4.playback?.url, 'https://cdn.example.test/ll-1.mp4');
  assert.equal(playMp4.playback?.kind, 'file');

  // Non-direct play falls back to existing type:1 JSON parses
  const playParsed = await tvRulePage(
    ctx,
    rule,
    'play',
    { site: rule.id, ref: '88', episode: 1 },
    undefined,
    [{ name: 'JSON解析', url: 'https://jx.example.test/api?url=' }],
    open,
  );
  assert.equal(playParsed.playback?.url, 'https://cdn.example.test/parsed/ll-1.m3u8');
  assert.equal(playParsed.playback?.headers?.Referer, 'https://v.example.test/');
  assert.equal(
    requested.some((u) => /\.(?:mp4|m3u8)/.test(u)),
    false,
  );
});

test('xbpq and appYsV2 block private SSRF URLs and reject media stream responses', async () => {
  const xbpqRule: TvRule = {
    id: 'rule-xbpq-ssrf',
    name: 'SSRF测试',
    type: 'xbpq',
    origin: 'https://vod.example.test',
    xbpqConfig: { 主页url: 'https://vod.example.test/' },
  };
  const appYsRule: TvRule = {
    id: 'rule-appys-ssrf',
    name: 'AppYs测试',
    type: 'appysv2',
    origin: 'https://api.example.test',
    appYsBaseUrl: 'https://api.example.test/api.php/app',
  };

  const neverCalled = async () => {
    throw new Error('open should not be called for private URLs');
  };

  await assert.rejects(() => xbpqEpisodes(xbpqRule, 'http://127.0.0.1/secret', { open: neverCalled }));
  await assert.rejects(() => xbpqPlay(xbpqRule, '线路1', 'http://169.254.169.254/latest/meta-data', { open: neverCalled }));
  await assert.rejects(() =>
    appYsV2Discover({ ...appYsRule, appYsBaseUrl: 'http://localhost:3000/api' }, '1', { open: neverCalled }),
  );
  await assert.rejects(() => appYsV2Play(appYsRule, '线路1', 'http://192.168.0.1/live.m3u8', { open: neverCalled }));

  // Media Content-Type must be refused immediately
  const mediaOpen = async (url: URL) => ({
    url,
    response: mockResponse('binary-stream', 'video/mp4'),
  });
  await assert.rejects(() => xbpqDiscover(xbpqRule, '1', { open: mediaOpen }));
  await assert.rejects(() => xbpqSearch({ ...xbpqRule, xbpqConfig: { 搜索url: 'https://vod.example.test/s?wd={wd}' } }, 'a', { open: mediaOpen }));
  await assert.rejects(() => appYsV2Episodes(appYsRule, '1', { open: mediaOpen }));
});
test('parseXbpqRule and runtime support absolute 主页url with relative 分类url/搜索url and reject private bracket fallbacks', async () => {
  const relCfg = {
    主页url: 'https://rel.example.test',
    分类: '电影$1',
    分类url: '/list/{cateId}-{catePg}.html[/list/{cateId}.html];;ak',
    搜索url: '/search.php;post;wd={wd}&pg={pg}',
    数组: '<li class="item">&&</li>',
    标题: 'title="&&"',
    链接: 'href="&&"',
  };
  assert.ok(parseXbpqRule(relCfg));
  // Relative URL without 主页url must be rejected
  assert.equal(parseXbpqRule({ 分类url: '/list/{cateId}.html' }), null);
  // Private bracket fallback must be rejected
  assert.equal(
    parseXbpqRule({ 主页url: 'https://rel.example.test', 分类url: '/list/{cateId}-{catePg}.html[http://127.0.0.1/1.html]' }),
    null,
  );
  // Non-http scheme in 分类url must be rejected
  assert.equal(parseXbpqRule({ 主页url: 'https://rel.example.test', 分类url: 'file:///etc/passwd' }), null);

  const rule: TvRule = {
    id: 'rule-xbpq-rel',
    name: '相对路径XBPQ',
    type: 'xbpq',
    origin: 'https://rel.example.test',
    xbpqConfig: relCfg,
  };
  const open = async (url: URL) => {
    if (url.href === 'https://rel.example.test/list/1.html') {
      return {
        url,
        response: mockResponse('<li class="item"><a href="/v/1" title="测试&#99999999;&#x110000;片"></a></li>'),
      };
    }
    if (url.href === 'https://rel.example.test/search.php') {
      return {
        url,
        response: mockResponse('<li class="item"><a href="/v/2" title="搜索片"></a></li>'),
      };
    }
    throw new Error('Unexpected URL: ' + url.href);
  };

  const disc = await xbpqDiscover(rule, undefined, { page: 1, open });
  assert.equal(disc.list[0].vod_name, '测试片');
  const found = await xbpqSearch(rule, '测试', { page: 1, open });
  assert.equal(found.list[0].vod_name, '搜索片');
});
