// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import {
  LibraryPlayerClient,
  returnToReader,
  SourcePlayerClient,
  parseLivePrefs,
  playerJson,
  videoFromWorkspace,
} from '../src/features/video/player-client.ts';
import { libraryPlaybackUrl, navigateToVideo, takeReaderHandoff } from '../src/features/sources/device-playback.ts';
const grant = 'g'.repeat(43);
const client = () =>
  new LibraryPlayerClient(
    '#' + new URLSearchParams({ library: 'https://reader.example/reader', grant, part: 'part-1' }),
  );
afterEach(() => vi.unstubAllGlobals());
it('carries a scoped playlist grant only in the fragment, with separate HTTPS and HTTP entry selection', () => {
  const link = new URL(libraryPlaybackUrl('https://reader.example/reader', grant, 'part-1'));
  expect(link.protocol).toBe('https:');
  expect(link.pathname).toBe('/reader/device-player.html');
  expect(link.search).toBe('');
  expect(new URLSearchParams(link.hash.slice(1)).get('grant')).toBe(grant);
  expect(
    () => new LibraryPlayerClient('#library=https://reader.example&part=part-1&grant=account.jwt.token'),
  ).toThrow();
});
it('serializes progress revisions and bounds positions to the current library part', async () => {
  const calls: Array<{ path: string; init: RequestInit; body: Record<string, unknown> }> = [];
  let count = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname,
        body = init.body ? JSON.parse(String(init.body)) : {};
      calls.push({ path, init, body });
      if (path.endsWith('/playback'))
        return Response.json({
          id: 'session-' + ++count,
          partId: body.partId,
          streamUrl: '/api/v1/media/streams/s?ticket=' + 't'.repeat(43),
          contentType: 'video/mp4',
          position: 10,
          start: 10,
          end: 20,
          revision: 1,
          expiresAt: Date.now() + 3600000,
        });
      if (path.endsWith('/source')) return Response.json({ url: 'https://cdn.example/film.mp4', local: false });
      if (path.endsWith('/progress'))
        return Response.json({
          position: body.position,
          revision: Number(body.revision) + 1,
          completed: body.completed,
        });
      if (path.endsWith('/current')) return new Response(null, { status: 204 });
      throw Error('Unexpected endpoint ' + path);
    }),
  );
  const c = client();
  await c.select({ id: 'part-1', title: '电影' });
  await Promise.all([c.save(5), c.save(30)]);
  const updates = calls.filter((call) => call.path.endsWith('/progress'));
  expect(updates.map((call) => call.body)).toEqual([
    { sequence: 1, revision: 1, position: 10, completed: false },
    { sequence: 2, revision: 2, position: 20, completed: false },
  ]);
  await c.select({ id: 'part-2', title: '下集' });
  await c.save(15, true);
  expect(calls.at(-1)?.body.sequence).toBe(1);
  await c.close();
  expect(
    calls.every(
      (call) => call.init.credentials === 'omit' && !(call.init.headers as Record<string, string>).authorization,
    ),
  ).toBe(true);
  expect(calls.every((call) => !call.path.includes('/media/streams/'))).toBe(true);
  expect(calls.every((call) => (call.init.headers as Record<string, string>)['x-media-background'] === grant)).toBe(
    true,
  );
});
it('accepts empty 204 responses and rejects unsafe metadata URLs before media playback', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 204 })));
  await expect(playerJson('https://reader.example/revoke', undefined, {}, 'DELETE')).resolves.toBeUndefined();
  expect(() =>
    videoFromWorkspace({
      playback: { title: 'x', kind: 'file', url: 'javascript:alert(1)', path: '/unused' },
      page: { title: 'x', forms: [] },
      tv: false,
      values: {},
    }),
  ).toThrow();
});

it('cancels metadata requests on older Safari without AbortSignal.any', async () => {
  const unsupported = vi.spyOn(AbortSignal, 'any').mockImplementation(() => {
    throw new Error('unsupported');
  });
  const controller = new AbortController();
  vi.stubGlobal(
    'fetch',
    vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
        }),
    ),
  );
  try {
    const pending = playerJson('https://reader.example/metadata', undefined, {}, 'GET', controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(unsupported).not.toHaveBeenCalled();
  } finally {
    unsupported.mockRestore();
  }
});

it('starts source playback immediately from fragment without blocking on /info HEAD probe', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  const hash =
    '#' +
    new URLSearchParams({
      url: 'http://cdn.example.test/live/cctv1.m3u8',
      title: 'CCTV1',
      kind: 'hls',
      mode: 'live',
      info: 'https://reader.example/reader/api/v1/sources/playback/aaaaaaaaaaaaaaaaaaaaaaaa/bbbbbbbbbbbbbbbbbbbbbbbb/info',
    });
  const src = new SourcePlayerClient(hash);
  const instant = src.initialVideo();
  expect(instant.url).toBe('http://cdn.example.test/live/cctv1.m3u8');
  expect(instant.mode).toBe('live');
  const resolved = await src.video({
    playback: src.initial,
    page: {
      title: 'TV 直播',
      forms: [],
      outputs: [{ title: '直播偏好', format: 'json', text: JSON.stringify({ version: 'abc123', favorites: ['CCTV1'], demoted: [], preferred: {} }) }],
    },
    tv: true,
    values: {},
  });
  expect(resolved.url).toBe('http://cdn.example.test/live/cctv1.m3u8');
  expect(fetchMock).not.toHaveBeenCalled();
  const prefs = parseLivePrefs({
    title: 'TV 直播',
    forms: [],
    outputs: [{ title: '直播偏好', format: 'json', text: JSON.stringify({ version: 'abc123', favorites: ['CCTV1'], demoted: ['bad1'], preferred: { CCTV1: 'good1' } }) }],
  });
  expect(prefs).toEqual({ version: 'abc123', favorites: ['CCTV1'], demoted: ['bad1'], preferred: { CCTV1: 'good1' } });
});

it('returns to the actual Reader entry and falls back for new tabs and unrelated origins', () => {
  const back = vi.fn(),
    replace = vi.fn();
  vi.stubGlobal('history', { back });
  vi.stubGlobal('location', { replace });
  const base = 'https://reader.example/reader';
  const fallback = base + '/#/tv';
  const source = { base, fromReader: false } as SourcePlayerClient;
  vi.stubGlobal('navigation', undefined);
  returnToReader(source, fallback);
  for (const url of [
    null,
    'https://reader.example.evil/reader/#/tv',
    base + '/other/#/tv',
    base + '/#/sources?q=book',
  ]) {
    vi.stubGlobal('navigation', { currentEntry: { index: 1 }, entries: () => [{ url }, {}] });
    returnToReader(source, fallback);
  }
  expect(back).toHaveBeenCalledOnce();
  expect(replace).toHaveBeenCalledTimes(4);
  expect(replace).toHaveBeenCalledWith(fallback);
});

it('pairs WebKit returns only once in the same tab without forwarding the source query', () => {
  const assign = vi.fn();
  vi.stubGlobal('history', { length: 2, back: vi.fn() });
  vi.stubGlobal('navigation', undefined);
  vi.stubGlobal('location', { origin: 'https://reader.example', hash: '#/sources?q=private', assign });
  const path = '/api/v1/sources/playback/' + 'a'.repeat(24) + '/' + 'b'.repeat(24);
  const fragment = '#' + new URLSearchParams({ url: 'https://cdn.example/t.mp4', kind: 'file', info: 'https://reader.example'+path+'/info' });
  navigateToVideo('https://reader.example/device-player.html'+fragment);
  const hash = new URL(assign.mock.calls[0]![0]).hash;
  expect(hash).not.toContain('private');
  const client = new SourcePlayerClient(hash);
  expect(takeReaderHandoff(hash)).toBe(false);
  returnToReader(client, 'https://reader.example/#/tv');
  expect(history.back).toHaveBeenCalledOnce();
  navigateToVideo('http://player.example/device-player.html'+fragment);
  expect(assign.mock.calls[1]![0]).not.toContain('handoff');
  const replace = vi.fn();
  vi.stubGlobal('location', { origin: 'https://reader.example', hash: '#/media/video/player?item=a&part=b', assign, replace });
  navigateToVideo('https://reader.example/device-player.html'+fragment, { replace: true });
  expect(replace).toHaveBeenCalledOnce();
  expect(replace.mock.calls[0]![0]).not.toContain('handoff');
  const restored = new LibraryPlayerClient(
    '#' +
      new URLSearchParams({
        library: 'https://reader.example/reader',
        grant,
        part: 'part-1',
        back: 'https://reader.example/reader/#/media/video/player?item=a&part=b',
      }),
  );
  expect(restored.back).toBe('https://reader.example/reader/#/media/video');
});
