import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough, Readable } from 'node:stream';
import { execFileSync, spawnSync } from 'node:child_process';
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

const hasFfmpeg = spawnSync(process.env.MEDIA_FFMPEG_PATH || 'ffmpeg', ['-version']).status === 0;

for (const format of ['mpegts', 'flv'] as const) {
  test(
    `relay converts continuous HTTP ${format} into playable HLS and revokes its segments`,
    { skip: !hasFfmpeg },
    async () => {
      const payload = execFileSync(process.env.MEDIA_FFMPEG_PATH || 'ffmpeg', [
        '-hide_banner',
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'testsrc2=size=160x90:rate=10',
        '-f',
        'lavfi',
        '-i',
        'sine=frequency=440:sample_rate=44100',
        '-t',
        '6',
        '-c:v',
        'libx264',
        '-threads',
        '1',
        '-g',
        '10',
        '-pix_fmt',
        'yuv420p',
        '-c:a',
        'aac',
        '-f',
        format,
        'pipe:1',
      ]);
      let opens = 0;
      let upstream: PassThrough;
      const relay = new SourceRelay(async (url) => {
        opens++;
        upstream = new PassThrough();
        upstream.write(payload.subarray(0, 1));
        upstream.write(payload.subarray(1));
        return {
          url,
          response: Object.assign(upstream, {
            statusCode: 200,
            headers: { 'content-type': 'application/octet-stream' },
          }) as IncomingMessage,
        };
      });
      const plan = relay.create(owner, { title: 'Live', url: 'http://8.8.8.8/live', kind: 'hls' });
      const [ticket, asset] = parts(plan.path);
      try {
        const result = await relay.read(ticket, asset, () => true, undefined, AbortSignal.timeout(10000));
        assert.equal(result.headers['content-type'], 'application/vnd.apple.mpegurl');
        assert.match(String(result.body), /^#EXTM3U/);
        const segments = String(result.body)
          .split('\n')
          .filter((line) => line && !line.startsWith('#'));
        assert.ok(segments.length > 0);
        const segment = await relay.read(ticket, segments[0]!, () => true, undefined, AbortSignal.timeout(5000));
        assert.equal(segment.headers['content-type'], 'video/mp2t');
        const bytes = await drain(segment.body);
        assert.equal(bytes[0], 0x47);
        assert.ok(bytes.length > 188);
        const probe = JSON.parse(
          execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', 'pipe:0'], {
            input: bytes,
          }).toString(),
        );
        assert.equal(
          probe.streams.find((stream: { codec_type: string }) => stream.codec_type === 'video').codec_name,
          'h264',
        );
        assert.equal(
          probe.streams.find((stream: { codec_type: string }) => stream.codec_type === 'audio').codec_name,
          'aac',
        );
        await relay.read(ticket, asset, () => true, undefined, AbortSignal.timeout(5000));
        assert.equal(opens, 1, 'playlist reloads reuse the same upstream and remuxer');
        relay.revoke(ticket, 'member');
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(upstream!.destroyed, true, 'revocation closes the continuous upstream');
        await assert.rejects(relay.read(ticket, segments[0]!, () => true, undefined, AbortSignal.timeout(5000)));
      } finally {
        relay.revoke(ticket, 'member');
      }
    },
  );
}

test('relay recognizes an HLS signature split across HTTP chunks', async () => {
  const relay = new SourceRelay(async (url) => ({
    url,
    response: Object.assign(Readable.from(['#', 'EXT', 'M3U\n#EXTINF:4,\nsegment.ts\n']), {
      statusCode: 200,
      headers: { 'content-type': 'application/octet-stream' },
    }) as IncomingMessage,
  }));
  const plan = relay.create(owner, { title: 'Live', url: 'http://8.8.8.8/live', kind: 'hls' });
  try {
    const result = await relay.read(...parts(plan.path), () => true, undefined, AbortSignal.timeout(5000));
    assert.match(String(result.body), /^#EXTM3U/);
    assert.match(String(result.body), /[\w-]{24}/);
  } finally {
    relay.revoke(parts(plan.path)[0], 'member');
  }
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
