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
