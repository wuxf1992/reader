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
  const getMediaSession = vi.fn();
  const session = { loadMedia, endSession, getMediaSession },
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
    // Closing and reopening the settings sheet must preserve both ready state and the stop control.
    getMediaSession.mockReturnValue({ media: { contentId: 'https://cdn.test/master.m3u8?token=keep' } });
    await act(async () => render(null, root));
    await act(async () => render(
      <SourceCastControls media={media} url="https://cdn.test/master.m3u8?token=keep" kind="hls" title="样片" />, root,
    ));
    expect(button().textContent).toBe('Google Cast 投屏');
    await act(async () => [...root.querySelectorAll('button')].find((b) => b.textContent === '停止投屏')!.click());
    expect(endSession).toHaveBeenCalledWith(true);
    let complete!: () => void;
    requestSession.mockImplementationOnce(() => new Promise<void>((resolve) => { complete = resolve; }));
    await act(async () => button().click());
    expect(requestSession).toHaveBeenCalledTimes(2);
    await act(async () => render(
      <SourceCastControls media={media} url="https://cdn.test/next.mp4" kind="file" title="下一集" />, root,
    ));
    await act(async () => complete());
    expect(loadMedia).toHaveBeenCalledOnce();
    expect(root.textContent).not.toContain('停止投屏');
    loadMedia.mockImplementationOnce(() => new Promise<void>((resolve) => { complete = resolve; }));
    await act(async () => button().click());
    expect(loadMedia).toHaveBeenCalledTimes(2);
    // Closing the settings sheet while loadMedia finishes still pauses the active local video.
    await act(async () => render(null, root));
    await act(async () => complete());
    expect(pause).toHaveBeenCalledTimes(2);
    // Tearing down the player itself (clearing media.current) prevents a late loadMedia from pausing.
    await act(async () => render(
      <SourceCastControls media={media} url="https://cdn.test/next.mp4" kind="file" title="下一集" />, root,
    ));
    loadMedia.mockImplementationOnce(() => new Promise<void>((resolve) => { complete = resolve; }));
    await act(async () => button().click());
    expect(loadMedia).toHaveBeenCalledTimes(3);
    media.current = null;
    await act(async () => render(null, root));
    await act(async () => complete());
    expect(pause).toHaveBeenCalledTimes(2);
  } finally {
    await act(async () => render(null, root));
    root.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('Google Cast attaches WebVTT TextTrack for http(s) subtitles, handles isLive, and never sends blob subtitles', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const media = createRef<HTMLVideoElement>();
  media.current = document.createElement('video');
  media.current.currentTime = 42;
  vi.spyOn(media.current, 'pause').mockImplementation(() => {});
  const loadMedia = vi.fn().mockResolvedValue(undefined);
  const session = { loadMedia, endSession: vi.fn() };
  const context = { setOptions: vi.fn(), requestSession: vi.fn().mockResolvedValue(undefined), getCurrentSession: () => session };
  vi.stubGlobal('isSecureContext', true);
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android Chrome/150');
  vi.stubGlobal('cast', { framework: { CastContext: { getInstance: () => context } } });
  class MediaInfo {
    metadata?: unknown;
    streamType?: string;
    tracks?: unknown[];
    constructor(
      public contentId: string,
      public contentType: string,
    ) {}
  }
  class LoadRequest {
    currentTime?: number;
    autoplay?: boolean;
    activeTrackIds?: number[];
    constructor(public media: unknown) {}
  }
  class Track {
    trackContentId?: string;
    trackContentType?: string;
    subtype?: string;
    name?: string;
    language?: string;
    constructor(
      public trackId: number,
      public type: string,
    ) {}
  }
  vi.stubGlobal('chrome', {
    cast: {
      AutoJoinPolicy: { ORIGIN_SCOPED: 'origin' },
      media: {
        DEFAULT_MEDIA_RECEIVER_APP_ID: 'CC1AD845',
        MediaInfo,
        LoadRequest,
        Track,
        TrackType: { TEXT: 'TEXT' },
        TextTrackType: { SUBTITLES: 'SUBTITLES' },
        StreamType: { LIVE: 'LIVE', BUFFERED: 'BUFFERED' },
      },
    },
  });
  try {
    await act(async () =>
      render(
        <SourceCastControls
          media={media}
          url="https://reader.test/api/v1/media/streams/s1?ticket=t1"
          kind="file"
          title="电影 A"
          subtitleUrl="https://reader.test/api/v1/media/streams/s1/subtitles/sub-1?ticket=t1"
          subtitleLabel="简体中文"
          subtitleLanguage="zh"
        />,
        root,
      ),
    );
    const wvc = root.querySelector<HTMLAnchorElement>('a.source-cast-link')!;
    expect(wvc.getAttribute('href')).toBe(
      'wvc-x-callback://open?url=' +
        encodeURIComponent('https://reader.test/api/v1/media/streams/s1?ticket=t1') +
        '&title=' +
        encodeURIComponent('电影 A') +
        '&subtitle=' +
        encodeURIComponent('https://reader.test/api/v1/media/streams/s1/subtitles/sub-1?ticket=t1'),
    );
    const castBtn = () => [...root.querySelectorAll('button')][0]!;
    await act(async () => castBtn().click());
    await act(async () => castBtn().click());
    expect(loadMedia.mock.calls[0]![0]).toMatchObject({
      media: {
        contentId: 'https://reader.test/api/v1/media/streams/s1?ticket=t1',
        contentType: 'video/mp4',
        tracks: [
          {
            trackId: 1,
            type: 'TEXT',
            trackContentId: 'https://reader.test/api/v1/media/streams/s1/subtitles/sub-1?ticket=t1',
            trackContentType: 'text/vtt',
            subtype: 'SUBTITLES',
            name: '简体中文',
            language: 'zh',
          },
        ],
      },
      currentTime: 42,
      autoplay: true,
      activeTrackIds: [1],
    });

    // Blob subtitle URLs must never be sent to Cast or Web Video Caster, and isLive sets LIVE streamType without currentTime.
    await act(async () =>
      render(
        <SourceCastControls
          media={media}
          url="https://cdn.test/live.m3u8"
          kind="hls"
          title="CCTV1"
          subtitleUrl="blob:https://reader.test/local-vtt"
          isLive
        />,
        root,
      ),
    );
    expect(root.querySelector<HTMLAnchorElement>('a.source-cast-link')!.getAttribute('href')).not.toContain('subtitle=');
    await act(async () => castBtn().click());
    const liveReq = loadMedia.mock.calls[1]![0] as LoadRequest & { media: MediaInfo };
    expect(liveReq.media.streamType).toBe('LIVE');
    expect(liveReq.media.tracks).toBeUndefined();
    expect(liveReq.activeTrackIds).toBeUndefined();
    expect(liveReq.currentTime).toBeUndefined();
  } finally {
    await act(async () => render(null, root));
    root.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});

it('sets x-webkit-airplay, invokes AirPlay when enabled, and keeps WVC + Copy URL when remoteDisabled or on HTTP', async () => {
  const root = document.createElement('div');
  document.body.append(root);
  const media = createRef<HTMLVideoElement>();
  const picker = vi.fn();
  media.current = Object.assign(document.createElement('video'), { webkitShowPlaybackTargetPicker: picker });
  vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Safari/604.1');
  try {
    await act(async () =>
      render(<SourceCastControls media={media} url="http://cdn.test/stream.m3u8" kind="hls" title="剧集" />, root),
    );
    expect(media.current.getAttribute('x-webkit-airplay')).toBe('allow');
    const airplayBtn = [...root.querySelectorAll('button')].find((b) => b.textContent === 'AirPlay 投屏')!;
    expect(airplayBtn).toBeTruthy();
    await act(async () => airplayBtn.click());
    expect(picker).toHaveBeenCalledOnce();

    // When remoteDisabled is true, AirPlay is hidden but Web Video Caster and Copy URL remain available.
    await act(async () =>
      render(
        <SourceCastControls media={media} url="http://cdn.test/live.flv" kind="hls" title="直播流" remoteDisabled />,
        root,
      ),
    );
    expect([...root.querySelectorAll('button')].find((b) => b.textContent === 'AirPlay 投屏')).toBeUndefined();
    expect(root.querySelector<HTMLAnchorElement>('a.source-cast-link')?.getAttribute('href')).toContain(
      'wvc-x-callback://open?url=' + encodeURIComponent('http://cdn.test/live.flv'),
    );
    expect([...root.querySelectorAll('button')].find((b) => b.textContent === '复制直链')).toBeTruthy();

    // On HTTP Chrome pages, Google Cast is unavailable, a brief hint is shown, and Copy URL handles clipboard success & failure gracefully.
    vi.stubGlobal('isSecureContext', false);
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Android Chrome/150');
    const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    await act(async () =>
      render(
        <SourceCastControls
          media={createRef<HTMLVideoElement>()}
          url="http://192.168.1.5:5888/api/v1/media/streams/s1?ticket=t1"
          kind="file"
          title="局域网影片"
        />,
        root,
      ),
    );
    expect(root.textContent).toContain('HTTP 页面');
    expect([...root.querySelectorAll('button')].some((b) => b.textContent?.includes('Google Cast'))).toBe(false);
    const copyBtn = [...root.querySelectorAll('button')].find((b) => b.textContent === '复制直链')!;
    await act(async () => copyBtn.click());
    expect(writeText).toHaveBeenCalledWith('http://192.168.1.5:5888/api/v1/media/streams/s1?ticket=t1');
    expect(root.querySelector('[role="status"]')?.textContent).toContain('已复制直链');

    await act(async () => copyBtn.click());
    expect(root.querySelector('[role="status"]')?.textContent).toContain('复制失败');
  } finally {
    await act(async () => render(null, root));
    root.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  }
});
