import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SourcePlayback } from '../src/sources/source-playback.ts';

const owner = { userId: 'admin', sourceId: 'videos', authVersion: 1 };

function parts(path: string): [string, string] {
  const [ticket, asset] = path.split('/').slice(-2);
  assert.ok(ticket && asset);
  return [ticket, asset];
}

test('HLS, MP4 and audio return the original media URL without opening an upstream connection', () => {
  const playback = new SourcePlayback();
  for (const [file, kind] of [
    ['master.m3u8', 'hls'],
    ['video.mp4', 'file'],
    ['ch1.mp3', 'audio'],
    ['ch2.m4a', 'audio'],
  ]) {
    const url = 'https://unreachable.example.test/' + file + '?signature=keep%2Fme';
    const plan = playback.create(owner, { title: '样片', url });
    assert.equal(plan.kind, kind);
    assert.equal(plan.url, url);
    assert.equal(
      playback.redirect(...parts(plan.path), (value) => value === owner),
      url,
    );
  }
});

test('legacy tickets recheck permission and reject invented assets', () => {
  const playback = new SourcePlayback();
  const plan = playback.create(owner, { title: '样片', url: 'https://video.example.test/master.m3u8' });
  assert.throws(() => playback.redirect(...parts(plan.path), () => false), { code: 'SOURCE_PLAYBACK_EXPIRED' });
  assert.throws(() => playback.redirect(parts(plan.path)[0], 'unissued', () => true), {
    code: 'SOURCE_PLAYBACK_EXPIRED',
  });
  assert.throws(() => playback.redirect('unknown', parts(plan.path)[1], () => true), {
    code: 'SOURCE_PLAYBACK_EXPIRED',
  });
});

test('legacy tickets expire and the session cache stays bounded', (t) => {
  const playback = new SourcePlayback();
  const first = playback.create(owner, { title: '样片', url: 'https://video.example.test/video.mp4' });
  for (let i = 0; i < 64; i++) playback.create(owner, { title: '样片', url: 'https://video.example.test/video.mp4' });
  assert.throws(() => playback.redirect(...parts(first.path), () => true), { code: 'SOURCE_PLAYBACK_EXPIRED' });
  const current = playback.create(owner, { title: '样片', url: 'https://video.example.test/video.mp4' });
  const now = Date.now();
  t.mock.method(Date, 'now', () => now + 4 * 3600_000 + 1);
  assert.throws(() => playback.redirect(...parts(current.path), () => true), { code: 'SOURCE_PLAYBACK_EXPIRED' });
});

test('direct playback preserves URL validation and never accepts an arbitrary playback redirect', () => {
  const playback = new SourcePlayback();
  for (const url of [
    'http://127.0.0.1/hidden.mp4',
    'http://[::1]/hidden.mp4',
    'http://localhost/hidden.mp4',
    'file:///video.mp4',
    'javascript:alert(1)',
    'https://user:password@video.example.test/video.mp4',
    'https://video.example.test:9978/video.mp4',
    'https://video.example.test/watch.html',
    '/api/v1/sources/playback/ticket/asset',
  ]) {
    assert.throws(() => playback.create(owner, { title: 'invalid', url }), { code: 'SOURCE_PLAYBACK_URL' }, url);
  }
});

test('workspace separates live mode from HLS format and exposes only playback actions', () => {
  const playback = new SourcePlayback();
  const page = {
    title: 'Series',
    forms: [
      { id: 'delete', title: 'delete', submit: 'delete', fields: [] },
      { id: 'play', title: 'Episode 2', submit: 'Play', fields: [], values: { episode: 2 } },
    ],
    outputs: [{ title: 'secret', format: 'text' as const, text: 'private-api-key' }],
  };
  const plan = playback.create(
    owner,
    { title: 'Episode 1', url: 'https://media.example/video.m3u8' },
    { pageId: 'tv', tv: true, page, action: 'play', values: { episode: 1 } },
  );
  const args = parts(plan.path),
    mayPlay = () => true;
  assert.equal(plan.mode, 'vod');
  const view = playback.workspace(...args, mayPlay);
  assert.deepEqual(
    view.page.forms?.map((f) => f.id),
    ['play'],
  );
  assert.ok(!JSON.stringify(view).includes('private-api-key'));
  assert.throws(() => playback.action(...args, mayPlay, 'delete', {}), { code: 'SOURCE_PLAYBACK_SCOPE' });
  const first = playback.action(...args, mayPlay, 'live-play', { channel: 'old' });
  const second = playback.action(...args, mayPlay, 'live-play', { channel: 'new' });
  const livePage = { ...page, playback: { title: 'Live', url: 'http://8.8.8.8/a.m3u8', kind: 'hls' as const } };
  assert.throws(() => playback.update(...args, mayPlay, livePage, 'live-play', {}, first.generation), {
    code: 'SOURCE_PLAYBACK_SUPERSEDED',
  });
  const updated = playback.update(...args, mayPlay, livePage, 'live-play', { channel: 'new' }, second.generation);
  assert.equal(updated.playback.mode, 'live');
  assert.equal(updated.playback.url, 'http://8.8.8.8/a.m3u8');
  const browsing = playback.action(...args, mayPlay, 'search', { query: 'another series' });
  const whileBrowsing = playback.update(
    ...args,
    mayPlay,
    { title: 'Search', forms: [] },
    'search',
    { query: 'another series' },
    browsing.generation,
  );
  assert.equal(whileBrowsing.page.title, 'Search');
  assert.equal(whileBrowsing.queue?.page.title, 'Series');
  assert.equal(whileBrowsing.playback.mode, 'live');
  assert.throws(() => playback.workspace(...args, () => false), { code: 'SOURCE_PLAYBACK_EXPIRED' });
});

test('plugin playback capabilities cannot invoke forms outside the supplied episode list', () => {
  const playback = new SourcePlayback();
  const page = {
    title: 'Series',
    forms: [{ id: 'play', title: 'Episode 2', submit: 'Play', fields: [], values: { episode: 2 } }],
  };
  const plan = playback.create(
    owner,
    { title: 'Episode 1', url: 'https://media.example/a.mp4' },
    { pageId: 'series', tv: false, page, action: 'play', values: { password: 'never-return' } },
  );
  const args = parts(plan.path);
  assert.deepEqual(playback.workspace(...args, () => true).values, {});
  assert.throws(() => playback.action(...args, () => true, 'play', { episode: 99 }), { code: 'SOURCE_PLAYBACK_SCOPE' });
  assert.ok(playback.action(...args, () => true, 'play', { episode: 2 }));
});

test('live prefetch does not bump session generation or supersede concurrent user actions', () => {
  const playback = new SourcePlayback();
  const page = { title: 'TV 直播', forms: [] };
  const plan = playback.create(
    owner,
    { title: 'CCTV1', url: 'https://cdn.example/1.m3u8', kind: 'hls' },
    { pageId: 'tv', tv: true, page, action: 'live-play', values: { channel: 'a' } },
  );
  const args = parts(plan.path);
  const userAction = playback.action(...args, () => true, 'live-play', { channel: 'b' });
  // Prefetch runs while userAction is in flight — must not supersede userAction.
  const prefetched = playback.prefetchAction(...args, () => true, 'live');
  assert.equal(prefetched.owner.userId, owner.userId);
  assert.throws(() => playback.prefetchAction(...args, () => true, 'live-play'), { code: 'SOURCE_PLAYBACK_SCOPE' });
  const updated = playback.update(
    ...args,
    () => true,
    { title: 'TV 直播', forms: [], playback: { title: 'CCTV2', url: 'https://cdn.example/2.m3u8', kind: 'hls' } },
    'live-play',
    { channel: 'b' },
    userAction.generation,
  );
  assert.equal(updated.playback.title, 'CCTV2');
});

test('tv playback ticket allows playback live-pref ops but blocks custom source management', () => {
  const playback = new SourcePlayback();
  const page = { title: 'TV 直播', forms: [] };
  const plan = playback.create(
    owner,
    { title: 'CCTV1', url: 'https://cdn.example/1.m3u8', kind: 'hls' },
    { pageId: 'tv', tv: true, page, action: 'live-play', values: { channel: 'a' } },
  );
  const args = parts(plan.path);
  assert.ok(playback.action(...args, () => true, 'live-pref', { op: 'favorite', title: 'CCTV1' }));
  assert.ok(playback.action(...args, () => true, 'live-pref', { op: 'demote', channel: 'a' }));
  assert.throws(
    () => playback.action(...args, () => true, 'live-pref', { op: 'save-source', name: 'x', url: 'https://a.test/1.m3u' }),
    { code: 'SOURCE_PLAYBACK_SCOPE' },
  );
  assert.throws(
    () => playback.action(...args, () => true, 'live-pref', { op: 'delete-source', sourceId: 'custom-1234' }),
    { code: 'SOURCE_PLAYBACK_SCOPE' },
  );
});
