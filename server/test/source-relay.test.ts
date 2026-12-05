import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { SourcePlayback } from '../src/sources/source-playback.ts';
import { SourceRelay, rewritePlaylist } from '../src/sources/source-relay.ts';
const owner = { userId: 'member', sourceId: 'tv', authVersion: 1 };
const parts = (path: string) => path.split('/').slice(-2) as [string, string];

test('direct tickets cannot relay implicitly or authorize another user', () => {
  const direct = new SourcePlayback();
  const plan = direct.create(owner, { title: 'sample', url: 'https://cdn.example.test/video.mp4' });
  assert.equal(
    direct.redirect(...parts(plan.path), () => true),
    plan.url,
  );
  assert.throws(() => direct.relayRequest(...parts(plan.path), 'other', () => true));
  assert.throws(() => direct.relayRequest(...parts(plan.path), 'member', () => false));
  assert.equal(direct.relayRequest(...parts(plan.path), 'member', () => true).owner, owner);
});

test('explicit relay rewrites HLS child links, forwards only source headers, and can be revoked', async () => {
  let opens = 0;
  const relay = new SourceRelay(async (url, headers) => {
    opens++;
    assert.equal(headers.Referer, 'https://site.example.test/');
    assert.equal('Cookie' in headers, false);
    const body = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:3,\nsegment.ts\n';
    return {
      url,
      response: Object.assign(Readable.from([body]), {
        statusCode: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      }) as IncomingMessage,
    };
  });
  const plan = relay.create(owner, {
    title: 'sample',
    url: 'https://cdn.example.test/master.m3u8',
    headers: { Referer: 'https://site.example.test/', Cookie: 'never-forward' },
  });
  assert.equal(opens, 0);
  const result = await relay.read(...parts(plan.path), () => true, undefined, AbortSignal.timeout(5000));
  assert.equal(opens, 1);
  assert.equal(typeof result.body, 'string');
  assert.ok(!String(result.body).includes('https://'));
  assert.match(String(result.body), /URI="[\w-]{24}"/);
  relay.revoke(parts(plan.path)[0], 'other');
  await relay.read(...parts(plan.path), () => true, undefined, AbortSignal.timeout(5000));
  relay.revoke(parts(plan.path)[0], 'member');
  await assert.rejects(relay.read(...parts(plan.path), () => true, undefined, AbortSignal.timeout(5000)));
  assert.throws(() => rewritePlaylist('<html>not HLS</html>', () => ''));
  assert.throws(() => rewritePlaylist('#EXTM3U\n{$variable}\n', () => ''));
});
