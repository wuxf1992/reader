import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import Fastify from 'fastify';
import { loadConfig } from '../src/config/index.ts';
import { openDatabase } from '../src/db/index.ts';
import { Scanner } from '../src/indexer/scanner.ts';
import { UserService } from '../src/services/users.ts';
import { ShelfService } from '../src/services/shelf.ts';
import { SyncService } from '../src/services/sync.ts';
import { TtsService } from '../src/services/tts.ts';
import { BrowseService } from '../src/services/browse.ts';
import { signAccessToken } from '../src/services/tokens.ts';
import { buildApp } from '../src/http/app.ts';
import type { AppContext } from '../src/http/context.ts';

const CAST_ORIGIN = 'https://www.gstatic.com';

test('cast stream and subtitle endpoints enforce tickets and emit wildcard CORS under restricted CORS_ORIGINS', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'reader-media-cast-'));
  const booksDir = join(root, 'books');
  const mediaDir = join(root, 'videos');
  await mkdir(booksDir, { recursive: true });
  await mkdir(mediaDir, { recursive: true });
  await writeFile(join(mediaDir, 'Demo.mp4'), Buffer.from('0123456789abcdef'));
  await writeFile(join(mediaDir, 'Demo.zh-CN.srt'), '1\n00:00:01,000 --> 00:00:03,000\n<b>投屏字幕</b>\n');

  const prevEnv = {
    BOOKS_DIR: process.env.BOOKS_DIR,
    DATA_DIR: process.env.DATA_DIR,
    READER_TOKEN_SECRET: process.env.READER_TOKEN_SECRET,
    CORS_ORIGINS: process.env.CORS_ORIGINS,
  };
  process.env.BOOKS_DIR = booksDir;
  process.env.DATA_DIR = join(root, 'data');
  process.env.READER_TOKEN_SECRET = 'media-cast-test-secret-long-enough';
  process.env.CORS_ORIGINS = 'https://reader.example.com';

  const config = { ...loadConfig(), logLevel: 'silent' };
  const db = openDatabase(config);
  const silent = Fastify({ logger: false });
  const ctx: AppContext = {
    config,
    db,
    scanner: new Scanner(db, config, { info: () => {}, warn: () => {} }),
    users: new UserService(db, config),
    shelf: new ShelfService(db),
    sync: undefined as never,
    tts: new TtsService(config),
    browse: undefined as never,
    log: silent.log,
  };
  ctx.sync = new SyncService(db, ctx.shelf);
  ctx.browse = new BrowseService(db, config, ctx.shelf);

  db.run(
    'INSERT INTO users(id,username,password_hash,role,created_at,updated_at) VALUES(?,?,?,?,0,0)',
    'admin',
    'admin',
    'unused',
    'admin',
  );
  const app = buildApp(ctx);
  await app.ready();

  t.after(async () => {
    await app.close();
    await silent.close();
    db.close();
    await rm(root, { recursive: true, force: true });
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  const adminHeaders = {
    authorization: 'Bearer ' + signAccessToken(config, { id: 'admin', role: 'admin' }).token,
  };

  // Create library and scan so we have a real playback session, stream ticket, and sidecar subtitle.
  const created = await app.inject({
    method: 'POST',
    url: '/api/v1/media/libraries',
    headers: adminHeaders,
    payload: { name: 'Cast Videos', kind: 'video', root: mediaDir, access: 'all' },
  });
  assert.equal(created.statusCode, 201, created.body);
  const libraryId = created.json().id as string;

  const scan = await app.inject({
    method: 'POST',
    url: `/api/v1/media/libraries/${libraryId}/scan`,
    headers: adminHeaders,
  });
  assert.equal(scan.statusCode, 202, scan.body);
  const jobId = scan.json().id as string;
  for (let i = 0; i < 100; i++) {
    const job = (await app.inject({ url: `/api/v1/media/jobs/${jobId}`, headers: adminHeaders })).json();
    if (job.status === 'succeeded') break;
    await delay(20);
  }

  const items = (await app.inject({ url: `/api/v1/media/libraries/${libraryId}/items`, headers: adminHeaders })).json();
  const detail = (
    await app.inject({ url: `/api/v1/media/items/${items.items[0].id}`, headers: adminHeaders })
  ).json();
  const partId = detail.editions[0].parts[0].id as string;
  const assetId = detail.editions[0].parts[0].assetId as string;

  const subList = (
    await app.inject({ url: `/api/v1/media/assets/${assetId}/subtitles`, headers: adminHeaders })
  ).json();
  assert.equal(subList.items.length, 1);
  const subtitleId = subList.items[0].id as string;

  const sessionRes = await app.inject({
    method: 'POST',
    url: '/api/v1/media/playback',
    headers: adminHeaders,
    payload: { partId },
  });
  assert.equal(sessionRes.statusCode, 201, sessionRes.body);
  const session = sessionRes.json() as { id: string; streamUrl: string };
  const ticket = new URL(session.streamUrl, 'http://localhost').searchParams.get('ticket')!;
  assert.ok(ticket.length >= 40);

  const castSubtitleUrl = `/api/v1/media/streams/${session.id}/subtitles/${encodeURIComponent(subtitleId)}`;

  // 1. Valid ticket returns WebVTT with required security/CORS headers even under restricted CORS_ORIGINS.
  const subOk = await app.inject({
    url: `${castSubtitleUrl}?ticket=${encodeURIComponent(ticket)}`,
    headers: { origin: CAST_ORIGIN },
  });
  assert.equal(subOk.statusCode, 200, subOk.body);
  assert.equal(subOk.headers['content-type'], 'text/vtt; charset=utf-8');
  assert.equal(subOk.headers['cache-control'], 'private, no-store');
  assert.equal(subOk.headers['referrer-policy'], 'no-referrer');
  assert.equal(subOk.headers['access-control-allow-origin'], '*');
  assert.ok(subOk.body.startsWith('WEBVTT\n\n'));
  assert.ok(subOk.body.includes('投屏字幕'));
  assert.ok(!subOk.body.includes('<b>'));

  // 2. Missing, malformed, invalid tickets and unknown subtitle IDs are rejected.
  const subMissing = await app.inject({ url: castSubtitleUrl, headers: { origin: CAST_ORIGIN } });
  assert.equal(subMissing.statusCode, 400);

  const subWrong = await app.inject({
    url: `${castSubtitleUrl}?ticket=${'a'.repeat(43)}`,
    headers: { origin: CAST_ORIGIN },
  });
  assert.equal(subWrong.statusCode, 401);
  assert.equal(subWrong.json().error.code, 'MEDIA_TICKET');

  const subForgedId = await app.inject({
    url: `/api/v1/media/streams/${session.id}/subtitles/forged?ticket=${encodeURIComponent(ticket)}`,
    headers: { origin: CAST_ORIGIN },
  });
  assert.equal(subForgedId.statusCode, 404);

  // 3. Stream GET (including Range) and OPTIONS preflights emit ACAO: * under restricted CORS_ORIGINS.
  const streamOk = await app.inject({
    url: session.streamUrl,
    headers: { origin: CAST_ORIGIN, range: 'bytes=0-3' },
  });
  assert.equal(streamOk.statusCode, 206, streamOk.body);
  assert.equal(streamOk.headers['access-control-allow-origin'], '*');
  assert.equal(streamOk.body, '0123');

  for (const preflightUrl of [`/api/v1/media/streams/${session.id}`, castSubtitleUrl]) {
    const preflight = await app.inject({
      method: 'OPTIONS',
      url: preflightUrl,
      headers: { origin: CAST_ORIGIN, 'access-control-request-method': 'GET' },
    });
    assert.equal(preflight.statusCode, 204);
    assert.equal(preflight.headers['access-control-allow-origin'], '*');
  }

  // 4. Restricted CORS still protects authenticated API routes and dot-segment attempts.
  for (const blockedUrl of [
    '/api/v1/media/libraries',
    `/api/v1/media/assets/${assetId}/subtitles/${subtitleId}`,
    '/api/v1/media/streams/..',
  ]) {
    const blocked = await app.inject({
      url: blockedUrl,
      headers: { ...adminHeaders, origin: CAST_ORIGIN },
    });
    assert.equal(blocked.statusCode, 403, `expected 403 for ${blockedUrl}`);
  }

  // 5. Revoking account auth_version immediately invalidates cast subtitle ticket.
  db.run('UPDATE users SET auth_version = auth_version + 1 WHERE id = ?', 'admin');
  const subRevoked = await app.inject({
    url: `${castSubtitleUrl}?ticket=${encodeURIComponent(ticket)}`,
    headers: { origin: CAST_ORIGIN },
  });
  assert.equal(subRevoked.statusCode, 401);
  assert.equal(subRevoked.json().error.code, 'MEDIA_TICKET');
});
