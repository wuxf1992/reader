import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { SourcePlayback } from '../src/sources/source-playback.ts';
const owner = { userId: 'member', sourceId: 'tv', authVersion: 1 };
const parts = (path: string) => path.split('/').slice(-2) as [string, string];

test('playback info only issues HEAD and closes the response without consuming media bytes', async () => {
  let opens = 0,
    reads = 0;
  const source = new Readable({
    read() {
      reads++;
      this.push(Buffer.alloc(1024));
    },
  });
  const playback = new SourcePlayback(async (_url, headers, _signal, _origin, method) => {
    opens++;
    assert.equal(method?.method, 'HEAD');
    assert.equal(headers['User-Agent'], 'provider-player');
    assert.equal(headers.Cookie, undefined);
    return {
      url: new URL('http://cdn.example.test/final.m3u8?token=keep'),
      response: Object.assign(source, {
        statusCode: 200,
        headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      }) as IncomingMessage,
    };
  });
  const plan = playback.create(owner, {
    title: 'Live',
    url: 'http://8.8.8.8:8080/live.php',
    kind: 'hls',
    headers: { 'User-Agent': 'provider-player', Cookie: 'never' },
  });
  const info = await playback.info(...parts(plan.path), () => true, AbortSignal.timeout(1000));
  assert.equal(info.url, 'http://cdn.example.test/final.m3u8?token=keep');
  assert.equal(reads, 0);
  assert.equal(source.destroyed, true);
  assert.equal(opens, 1);
  await assert.rejects(playback.info(...parts(plan.path), () => false, AbortSignal.timeout(1000)));
  assert.equal(opens, 1);
});

test('sources that reject HEAD keep their original direct URL without a GET fallback', async () => {
  const playback = new SourcePlayback(async (url, _headers, _signal, _origin, method) => {
    assert.equal(method?.method, 'HEAD');
    return {
      url,
      response: Object.assign(Readable.from(['never consume']), { statusCode: 405, headers: {} }) as IncomingMessage,
    };
  });
  const plan = playback.create(owner, { title: 'Live', url: 'http://8.8.8.8/a.m3u8', kind: 'hls' });
  assert.deepEqual(await playback.info(...parts(plan.path), () => true, AbortSignal.timeout(1000)), { url: plan.url });
});
