// @vitest-environment jsdom
import { act, createRef } from 'react';
import { expect, it, vi } from 'vitest';
import { render } from '../src/shared/ui/render-root.ts';
import { SourceCastControls } from '../src/features/sources/components/SourceCastControls.tsx';

it('Google Cast sends the original HLS URL and current position, without Reader or blob URLs', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const media = createRef<HTMLVideoElement>();
  media.current = document.createElement('video');
  Object.defineProperty(media.current, 'currentSrc', { value: 'blob:https://reader.test/local-mse' });
  media.current.currentTime = 37;
  const pause = vi.spyOn(media.current, 'pause').mockImplementation(() => {});
  const loadMedia = vi.fn().mockResolvedValue(undefined),
    endSession = vi.fn();
  const session = { loadMedia, endSession },
    requestSession = vi.fn().mockResolvedValue(undefined);
  const context = { setOptions: vi.fn(), requestSession, getCurrentSession: () => session };
  vi.stubGlobal('isSecureContext', true);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android Chrome/150');
  vi.stubGlobal('cast', { framework: { CastContext: { getInstance: () => context } } });
  class MediaInfo {
    constructor(
      public contentId: string,
      public contentType: string,
    ) {}
  }
  class LoadRequest {
    constructor(public media: unknown) {}
  }
  vi.stubGlobal('chrome', {
    cast: {
      AutoJoinPolicy: { ORIGIN_SCOPED: 'origin' },
      media: { DEFAULT_MEDIA_RECEIVER_APP_ID: 'CC1AD845', MediaInfo, LoadRequest },
    },
  });
  try {
    await act(async () =>
      render(
        <SourceCastControls
          media={media}
          url="https://cdn.test/master.m3u8?token=keep"
          kind="hls"
          title="样片"
          relaying={false}
        />,
        root,
      ),
    );
    const button = () => [...root.querySelectorAll('button')][0]!;
    await act(async () => button().click());
    expect(requestSession).not.toHaveBeenCalled();
    await act(async () => button().click());
    expect(requestSession).toHaveBeenCalledOnce();
    expect(loadMedia.mock.calls[0]![0]).toMatchObject({
      media: { contentId: 'https://cdn.test/master.m3u8?token=keep', contentType: 'application/x-mpegURL' },
      currentTime: 37,
      autoplay: true,
    });
    expect(pause).toHaveBeenCalledOnce();
    await act(async () => [...root.querySelectorAll('button')].find((b) => b.textContent === '停止投屏')!.click());
    expect(endSession).toHaveBeenCalledWith(true);
    await act(async () =>
      render(
        <SourceCastControls media={media} url="https://cdn.test/master.m3u8" kind="hls" title="样片" relaying />,
        root,
      ),
    );
    expect(root.querySelector('button')).toBeNull();
  } finally {
    await act(async () => render(null, root));
    root.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
