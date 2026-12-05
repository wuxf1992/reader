// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from '../src/shared/ui/render-root.ts';
import { SourcePlaybackPlayer } from '../src/features/sources/components/SourcePlaybackPlayer.tsx';

const hls = vi.hoisted(() => ({
  players: [] as Array<{ loadSource: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>; fail: () => void }>,
}));
vi.mock('hls.js', () => ({
  default: class {
    static Events = { ERROR: 'error' };
    static isSupported() {
      return true;
    }
    loadSource = vi.fn();
    attachMedia = vi.fn();
    destroy = vi.fn();
    fail = () => {};
    constructor() {
      hls.players.push(this);
    }
    on(_event: string, callback: (event: string, data: { fatal: boolean }) => void) {
      this.fail = () => callback('error', { fatal: true });
    }
  },
}));

let root: HTMLDivElement;
const path = '/api/v1/sources/playback/' + 'a'.repeat(24) + '/' + 'b'.repeat(24);
const paint = async (url?: string, kind: 'file' | 'hls' | 'audio' = 'file') => {
  await act(async () =>
    render(
      <SourcePlaybackPlayer
        playback={{ title: '样片', kind, path, ...(url === undefined ? {} : { url }) }}
        baseUrl="https://reader.example/reader"
      />,
      root,
    ),
  );
};

beforeEach(() => {
  root = document.createElement('div');
  document.body.append(root);
  hls.players.length = 0;
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, 'canPlayType').mockReturnValue('');
});
afterEach(async () => {
  await act(async () => render(null, root));
  root.remove();
  vi.restoreAllMocks();
});

it('plays MP4 directly and keeps failures on the source, without a reader proxy fallback', async () => {
  const url = 'https://media.example/video.mp4?signature=keep%2Fme';
  await paint(url);
  const video = root.querySelector('video')!;
  expect(video.src).toBe(url);
  await act(async () => video.dispatchEvent(new Event('error')));
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('无法直连视频源');
  expect(video.src).toBe(url);
  const link = root.querySelector('a')!;
  expect(link.href).toBe(url);
  expect(link.rel).toBe('noopener noreferrer');
});

it('loads HLS from the source and never switches to a proxy after a fatal error', async () => {
  const url = 'https://media.example/master.m3u8';
  await paint(url, 'hls');
  await vi.waitFor(() => expect(hls.players).toHaveLength(1));
  const player = hls.players[0]!;
  expect(player.loadSource).toHaveBeenCalledExactlyOnceWith(url);
  await act(async () => player.fail());
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('无法直连视频源');
  expect(player.loadSource).toHaveBeenCalledTimes(1);
  await paint('https://media.example/next.mp4');
  expect(player.destroy).toHaveBeenCalledTimes(1);
});

it('uses native HLS directly when the browser supports it', async () => {
  vi.mocked(HTMLMediaElement.prototype.canPlayType).mockReturnValue('maybe');
  await paint('https://media.example/master.m3u8', 'hls');
  expect(root.querySelector('video')?.src).toBe('https://media.example/master.m3u8');
  expect(hls.players).toHaveLength(0);
});

it.each([
  undefined,
  'javascript:alert(1)',
  'https://user:password@media.example/video.mp4',
  'https://reader.example/video.mp4',
])('refuses missing, unsafe or reader-hosted URLs: %s', async (url) => {
  await paint(url);
  expect(root.querySelector('video, audio, a')).toBeNull();
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('播放地址不可用');
  expect(hls.players).toHaveLength(0);
});

it('keeps failures on device and never offers server media relay', async () => {
  await paint('https://media.example/video.mp4');
  await act(async () => root.querySelector('video')!.dispatchEvent(new Event('error')));
  expect(root.querySelector('[role="alert"]')?.textContent).toContain('无法直连');
  expect(root.querySelector('[role="alertdialog"]')).toBeNull();
  expect(root.textContent).not.toContain('服务器转发');
});

it('calls Safari AirPlay from a user action without creating a relay', async () => {
  const pick = vi.fn();
  Object.defineProperty(HTMLVideoElement.prototype, 'webkitShowPlaybackTargetPicker', {
    configurable: true,
    value: pick,
  });
  try {
    await paint('https://media.example/video.mp4');
    const button = [...root.querySelectorAll('button')].find((b) => b.textContent === 'AirPlay 投屏')!;
    expect(button).toBeDefined();
    await act(async () => button.click());
    expect(pick).toHaveBeenCalledOnce();
    expect(root.querySelector('video')!.src).toBe('https://media.example/video.mp4');
  } finally {
    delete (HTMLVideoElement.prototype as unknown as Record<string, unknown>).webkitShowPlaybackTargetPicker;
  }
});

it('switches video fill modes and toggles web fullscreen cleanly', async () => {
  window.localStorage.removeItem('reader.tv.videoFit');
  await paint('https://media.example/video.mp4');
  const video = root.querySelector('video')!;
  expect(video.className).toContain('fit-contain');
  const button = (label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label)!;
  await act(async () => button('画面：适应').click());
  expect(video.className).toContain('fit-cover');
  await act(async () => button('画面：铺满').click());
  expect(video.className).toContain('fit-fill');
  await act(async () => button('网页全屏').click());
  expect(root.querySelector('.source-video-stage')?.className).toContain('is-web-fullscreen');
  await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })));
  expect(root.querySelector('.source-video-stage')?.className).not.toContain('is-web-fullscreen');
});

it('offers a device player for HTTP sources without server-relay controls', async () => {
  vi.stubEnv('VITE_TV_DEVICE_PLAYER_URL', 'http://player.example/device-player.html');
  const originalLocation = window.location;
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, protocol: 'https:', href: 'https://reader.example/reader/#/tv' },
  });
  try {
    await paint('http://media.example/cctv3.m3u8', 'hls');
    const link = root.querySelector<HTMLAnchorElement>('.source-http-primary-row > a')!;
    expect(link.textContent).toBe('设备直连播放');
    const destination = new URL(link.href);
    expect(destination.origin).toBe('http://player.example');
    expect(new URLSearchParams(destination.hash.slice(1)).get('url')).toBe('http://media.example/cctv3.m3u8');
    expect(root.querySelector('video')).toBeNull();
    expect(root.textContent).not.toContain('服务器转发');
  } finally {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
    vi.unstubAllEnvs();
  }
});

it.each([
  [
    'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
    'Safari 直接播放',
  ],
  ['Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15', 'Safari 直接播放'],
  ['Mozilla/5.0 (iPhone) AppleWebKit/605.1.15 CriOS/130.0 Mobile/15E148 Safari/604.1', '浏览器直接播放'],
  ['Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/130.0 Safari/537.36', '浏览器直接播放'],
])('opens the unchanged HTTP source in a new page without creating a relay: %s', async (userAgent, label) => {
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent);
  const originalLocation = window.location;
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, protocol: 'https:', href: 'https://reader.example/reader/#/tv' },
  });
  const url = 'http://media.example/live.php?id=1&signature=keep%2Fme%2Bok';
  try {
    await act(async () =>
      render(
        <SourcePlaybackPlayer
          playback={{ title: 'HTTP 频道', kind: 'hls', path, url }}
          baseUrl="https://reader.example/reader"
        />,
        root,
      ),
    );
    const link = root.querySelector<HTMLAnchorElement>('.source-http-primary-row > a')!;
    expect(link.textContent).toBe(label);
    expect(link.href).toBe(url);
    expect(link.target).toBe('_blank');
    expect(link.rel).toBe('noopener noreferrer');
    expect(link.hasAttribute('download')).toBe(false);
    expect(root.querySelector('video, audio')).toBeNull();
    expect(root.querySelector('[role="alertdialog"]')).toBeNull();
    expect(hls.players).toHaveLength(0);
  } finally {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  }
});
