// @vitest-environment jsdom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { render } from '../src/shared/ui/render-root.ts';
import { SourcePlaybackPlayer } from '../src/features/sources/components/SourcePlaybackPlayer.tsx';
import { navigateToVideo } from '../src/features/sources/device-playback.ts';
vi.mock('../src/features/sources/device-playback.ts', async (original) => ({
  ...(await original<object>()),
  navigateToVideo: vi.fn(),
}));
let root: HTMLDivElement;
const path = '/api/v1/sources/playback/' + 'a'.repeat(24) + '/' + 'b'.repeat(24);
beforeEach(() => {
  root = document.createElement('div');
  document.body.append(root);
  vi.mocked(navigateToVideo).mockClear();
});
afterEach(async () => {
  await act(async () => render(null, root));
  root.remove();
  vi.unstubAllEnvs();
});
it.each(['https://media.example/video.mp4?sign=keep%2Fok', 'http://media.example/live.php?sign=keep%2Fok'])(
  'opens every video in the shared page while preserving signed URLs and mode: %s',
  async (url) => {
    vi.stubEnv('VITE_TV_DEVICE_PLAYER_URL', 'http://player.example/device-player.html');
    await act(async () =>
      render(
        <SourcePlaybackPlayer
          playback={{ title: '频道', kind: 'hls', url, path, mode: 'live' }}
          baseUrl="https://reader.example/reader"
        />,
        root,
      ),
    );
    expect(root.querySelector('video')).toBeNull();
    expect(navigateToVideo).toHaveBeenCalledOnce();
    const target = new URL(vi.mocked(navigateToVideo).mock.calls[0]![0]);
    expect(target.protocol).toBe(url.startsWith('https:') ? 'https:' : 'http:');
    expect(target.pathname.endsWith('/device-player.html')).toBe(true);
    expect(new URLSearchParams(target.hash.slice(1)).get('url')).toBe(url);
    expect(new URLSearchParams(target.hash.slice(1)).get('mode')).toBe('live');
    expect(target.search).toBe('');
  },
);
it('keeps audio inline', async () => {
  await act(async () =>
    render(
      <SourcePlaybackPlayer
        playback={{ title: '听书', kind: 'audio', url: 'https://media.example/book.mp3', path }}
        baseUrl="https://reader.example/reader"
      />,
      root,
    ),
  );
  expect(root.querySelector('audio')?.src).toBe('https://media.example/book.mp3');
  expect(navigateToVideo).not.toHaveBeenCalled();
});
it('rejects unsafe URLs before navigating', async () => {
  await act(async () =>
    render(
      <SourcePlaybackPlayer
        playback={{ title: '无效', kind: 'file', url: 'javascript:alert(1)', path }}
        baseUrl="https://reader.example/reader"
      />,
      root,
    ),
  );
  expect(root.querySelector('[role=alert]')).not.toBeNull();
  expect(navigateToVideo).not.toHaveBeenCalled();
});
