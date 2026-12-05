import { expect, it } from 'vitest';
import { devicePlaybackUrl, readDevicePlayback } from '../src/features/sources/device-playback.ts';
import { sourceVideoFormat } from '../src/features/sources/source-video.ts';

it('passes media and a scoped metadata ticket in the fragment, without account credentials', () => {
  const playback = {
    title: '<频道>',
    kind: 'hls' as const,
    url: 'http://cdn.example/live.php?sign=keep%2Fme%2Bok',
    path: '/api/v1/sources/playback/' + 'a'.repeat(24) + '/' + 'b'.repeat(24),
  };
  const link = new URL(
    devicePlaybackUrl(playback, 'https://reader.example/reader', 'http://player.example/device-player.html'),
  );
  expect(link.search).toBe('');
  const parsed = readDevicePlayback(link.hash);
  expect(parsed.url).toBe(playback.url);
  expect(parsed.info).toBe('https://reader.example/reader' + playback.path + '/info');
  expect(parsed.title).toBe('<频道>');
  expect(devicePlaybackUrl(playback, 'https://reader.example', 'https://player.example/device-player.html')).toBe('');
  expect(devicePlaybackUrl({ ...playback, url: 'javascript:alert(1)' }, '', 'http://player.example')).toBe('');
  expect(() => readDevicePlayback('#url=javascript:alert(1)&kind=hls')).toThrow();
  expect(
    readDevicePlayback(
      '#url=http%3A%2F%2Fcdn.example%2Fa.mp4&kind=file&info=https%3A%2F%2Freader.example%2Fapi%2Fsecret',
    ).info,
  ).toBeUndefined();
});

it('recognizes media bytes even when extensions or MIME types are wrong', () => {
  const bytes = (text: string) => new TextEncoder().encode(text);
  expect(sourceVideoFormat(bytes('\uFEFF#EXTM3U\n'), 'text/plain')).toBe('hls');
  expect(sourceVideoFormat(new Uint8Array([0x47, 0x40, 0x10]), 'application/octet-stream')).toBe('mpegts');
  expect(sourceVideoFormat(bytes('FLV\x01'), 'application/octet-stream')).toBe('flv');
  expect(sourceVideoFormat(bytes('0000ftyp'), 'application/octet-stream')).toBe('file');
  expect(sourceVideoFormat(bytes('<html>error</html>'), 'text/html')).toBeUndefined();
});
