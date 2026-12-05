import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import type { IncomingMessage } from 'node:http';
import { SourcePlayback } from '../src/sources/source-playback.ts';
import { SourceRelay, rewritePlaylist } from '../src/sources/source-relay.ts';
const owner = { userId: 'member', sourceId: 'tv', authVersion: 1 };
const parts = (path: string) => path.split('/').slice(-2) as [string, string];

async function drain(body: string | Readable): Promise<Buffer> {
  if (typeof body === 'string') return Buffer.from(body);
  const chunks: Buffer[] = [];
  for await (const chunk of body) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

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

test('relay streams continuous HTTP MPEG-TS and FLV live channels without failing HLS parsing', async () => {
  const tsPayload = Buffer.concat([Buffer.from([0x47, 0x40, 0x00, 0x10]), Buffer.alloc(184, 0xaa)]);
  const flvPayload = Buffer.from([0x46, 0x4c, 0x56, 0x01, 0x05, 0x00, 0x00, 0x00, 0x09]);
  const relay = new SourceRelay(async (url) => {
    const isFlv = url.pathname.endsWith('.flv');
    return {
      url,
      response: Object.assign(Readable.from([isFlv ? flvPayload : tsPayload]), {
        statusCode: 200,
        headers: { 'content-type': 'application/octet-stream' },
      }) as IncomingMessage,
    };
  });

  const tsPlan = relay.create(owner, { title: 'CCTV1', url: 'http://8.8.8.8:14888/TV/iptv.php?id=1', kind: 'hls' });
  const tsRes = await relay.read(...parts(tsPlan.path), () => true, undefined, AbortSignal.timeout(5000));
  assert.equal(tsRes.status, 200);
  assert.equal(tsRes.headers['content-type'], 'video/mp2t');
  assert.deepEqual(await drain(tsRes.body as Readable), tsPayload);

  const flvPlan = relay.create(owner, { title: 'CCTV2', url: 'http://8.8.8.8:8080/live/cctv2.flv', kind: 'hls' });
  const flvRes = await relay.read(...parts(flvPlan.path), () => true, undefined, AbortSignal.timeout(5000));
  assert.equal(flvRes.status, 200);
  assert.equal(flvRes.headers['content-type'], 'video/x-flv');
  assert.deepEqual(await drain(flvRes.body as Readable), flvPayload);
});

test('relay allows image-disguised HLS segments while rejecting HTML error pages', async () => {
  const segBytes = Buffer.from([0x47, 0x40, 0x11, 0x10, 0x01, 0x02, 0x03]);
  const relay = new SourceRelay(async (url) => {
    if (url.pathname.endsWith('.m3u8')) {
      return {
        url,
        response: Object.assign(Readable.from(['#EXTM3U\n#EXTINF:4,\nchunk001.png\n']), {
          statusCode: 200,
          headers: { 'content-type': 'application/vnd.apple.mpegurl' },
        }) as IncomingMessage,
      };
    }
    if (url.pathname.endsWith('.png')) {
      return {
        url,
        response: Object.assign(Readable.from([segBytes]), {
          statusCode: 200,
          headers: { 'content-type': 'image/png' },
        }) as IncomingMessage,
      };
    }
    return {
      url,
      response: Object.assign(Readable.from(['<html><body>403 Forbidden</body></html>']), {
        statusCode: 200,
        headers: { 'content-type': 'text/html' },
      }) as IncomingMessage,
    };
  });

  const plan = relay.create(owner, { title: 'CDN Live', url: 'http://8.8.8.8:8080/live.m3u8', kind: 'hls' });
  const [ticket, playlistAsset] = parts(plan.path);
  const playlistRes = await relay.read(ticket, playlistAsset, () => true, undefined, AbortSignal.timeout(5000));
  const segAsset = String(playlistRes.body).trim().split('\n').pop()!;
  const segRes = await relay.read(ticket, segAsset, () => true, undefined, AbortSignal.timeout(5000));
  assert.equal(segRes.status, 200);
  assert.deepEqual(await drain(segRes.body as Readable), segBytes);

  const htmlPlan = relay.create(owner, { title: 'Bad', url: 'http://8.8.8.8:8080/error', kind: 'hls' });
  await assert.rejects(relay.read(...parts(htmlPlan.path), () => true, undefined, AbortSignal.timeout(5000)));
});
