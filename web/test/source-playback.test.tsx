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

it('asks before relay, keeps cancellation direct, and revokes the explicit relay on exit', async () => {
  const relayPath = '/api/v1/sources/relay/' + 'c'.repeat(24) + '/' + 'd'.repeat(24);
  const api = {
    confirmSourceRelay: vi.fn().mockResolvedValue({ path: relayPath }),
    stopSourceRelay: vi.fn().mockResolvedValue(undefined),
  };
  const url = 'https://media.example/video.mp4';
  await act(async () =>
    render(
      <SourcePlaybackPlayer
        playback={{ title: '样片', kind: 'file', path, url }}
        baseUrl="https://reader.example/reader"
        api={api}
      />,
      root,
    ),
  );
  const video = root.querySelector('video')!;
  await act(async () => video.dispatchEvent(new Event('error')));
  expect(root.querySelector('[role="alertdialog"]')?.textContent).toContain('消耗服务器流量');
  expect(api.confirmSourceRelay).not.toHaveBeenCalled();
  const button = (label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label)!;
  await act(async () => button('取消，保持直连').click());
  expect(video.src).toBe(url);
  expect(api.confirmSourceRelay).not.toHaveBeenCalled();
  await act(async () => button('尝试服务器转发').click());
  await act(async () => button('继续转发播放').click());
  expect(api.confirmSourceRelay).toHaveBeenCalledExactlyOnceWith(path);
  expect(video.src).toBe('https://reader.example/reader' + relayPath);
  expect(root.textContent).toContain('服务器转发中（已确认）');
  await act(async () => render(null, root));
  expect(api.stopSourceRelay).toHaveBeenCalledExactlyOnceWith(relayPath);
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

it('presents compact HTTP stage with external proxy, app launcher chips and explicit server relay', async () => {
  const relayPath = '/api/v1/sources/relay/' + 'e'.repeat(24) + '/' + 'f'.repeat(24);
  const api = {
    confirmSourceRelay: vi.fn().mockResolvedValue({ path: relayPath }),
    stopSourceRelay: vi.fn().mockResolvedValue(undefined),
  };
  const originalLocation = window.location;
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: { ...originalLocation, protocol: 'https:', href: 'https://reader.example/reader/#/tv' },
  });
  try {
    await act(async () =>
      render(
        <SourcePlaybackPlayer
          playback={{ title: 'CCTV3', kind: 'hls', path, url: 'http://media.example/cctv3.m3u8' }}
          baseUrl="https://reader.example/reader"
          api={api}
          externalProxyUrl="https://proxy.example/?url="
        />,
        root,
      ),
    );
    expect(root.querySelector('.source-proto-badge')?.textContent).toBe('HTTP');
    expect(root.querySelector('.source-http-stage')?.textContent).toContain('外部代理播放');
    expect(root.querySelector('.source-http-stage')?.textContent).toContain('通过服务器转发播放');
    expect(root.querySelector('.source-http-apps')?.textContent).toContain('VLC');
    expect(api.confirmSourceRelay).not.toHaveBeenCalled();
    expect(root.querySelector('[role="alertdialog"]')).toBeNull();
    const button = (label: string) => [...root.querySelectorAll('button')].find((b) => b.textContent === label)!;
    await act(async () => button('通过服务器转发播放').click());
    expect(root.querySelector('[role="alertdialog"]')?.textContent).toContain('消耗服务器流量');
    await act(async () => button('继续转发播放').click());
    await vi.waitFor(() => expect(api.confirmSourceRelay).toHaveBeenCalledExactlyOnceWith(path));
  } finally {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation });
  }
});
