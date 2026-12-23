import { t } from '../../shared/i18n/index.ts';
export type VideoFormat = 'hls' | 'file' | 'mpegts' | 'flv';
export type SourceVideoStats = {
  speedBps?: number;
};
export type SourceTracks = {
  qualities: Array<{ value: number; label: string }>;
  audio: Array<{ value: number; label: string }>;
  quality(value: number): void;
  audioTrack(value: number): void;
};

let hlsModule: Promise<typeof import('hls.js')> | undefined;
let mpegtsModule: Promise<typeof import('mpegts.js')> | undefined;

function loadHls() {
  return (hlsModule ??= import('hls.js'));
}

function loadMpegts() {
  return (mpegtsModule ??= import('mpegts.js'));
}

/** Preload HLS/MPEG-TS playback engine chunks ahead of time so live switches never wait on dynamic JS downloads. */
export function preloadVideoEngines() {
  if (typeof window === 'undefined') return;
  void loadHls().catch(() => {
    hlsModule = undefined;
  });
  void loadMpegts().catch(() => {
    mpegtsModule = undefined;
  });
}

export function sourceVideoFormat(head: Uint8Array, mime: string): VideoFormat | undefined {
  const text = new TextDecoder()
    .decode(head)
    .replace(/^\uFEFF/, '')
    .trimStart();
  if (text.startsWith('#EXTM3U')) return 'hls';
  if (head[0] === 0x46 && head[1] === 0x4c && head[2] === 0x56) return 'flv';
  if (head[0] === 0x47 && !/text\/html|text\/plain|application\/json/i.test(mime)) return 'mpegts';
  if (new TextDecoder().decode(head.subarray(4, 8)) === 'ftyp' || /video\/mp4/i.test(mime)) return 'file';
  if (/mpegurl/i.test(mime)) return 'hls';
  if (/mp2t/i.test(mime)) return 'mpegts';
  if (/flv/i.test(mime)) return 'flv';
  return undefined;
}

function isAppleSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent;
  return /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|Edg|OPR|Android/i.test(ua);
}

/** All media bytes stay between the browser and the source; never fall back to a Reader relay. */
export function playSourceVideo(
  video: HTMLVideoElement,
  url: string,
  kind: 'hls' | 'file',
  live: boolean,
  failed: (message?: string) => void,
  mode: (text: string) => void = () => {},
  tracks: (value: SourceTracks) => void = () => {},
  onStats: (stats: SourceVideoStats) => void = () => {},
  onAutoplayBlocked: () => void = () => {},
) {
  let disposed = false;
  let destroyEngine = () => {};
  let nativeFallback = false;
  let triedNative = false;
  let activeFormat: VideoFormat = kind;
  let activeUrl = url;
  const controller = new AbortController();
  const initialRemotePlayback = video.disableRemotePlayback;
  const fail = (message?: string) => {
    if (!disposed) failed(message);
  };
  const closeEngine = () => {
    destroyEngine();
    destroyEngine = () => {};
  };
  const tryPlay = (attempt?: Promise<void> | void) => {
    if (disposed) return;
    const promise = attempt ?? video.play();
    if (promise && typeof promise.then === 'function') {
      void promise.catch((err: unknown) => {
        if (disposed) return;
        const name = err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : '';
        if (name === 'NotAllowedError') onAutoplayBlocked();
      });
    }
  };

  async function probe(targetUrl = activeUrl): Promise<{ format?: VideoFormat; finalUrl?: string }> {
    if (disposed) return {};
    const abort = new AbortController();
    const cancel = () => abort.abort();
    controller.signal.addEventListener('abort', cancel, { once: true });
    // 4s covers slow 302 redirectors (e.g. YY/Huya ~2.2s) without double-fetching.
    const timer = window.setTimeout(cancel, 4000);
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      const response = await fetch(targetUrl, { signal: abort.signal, credentials: 'omit' });
      if (!response.ok) return {};
      const resolved =
        response.url &&
        /^https?:\/\//i.test(response.url) &&
        !(typeof location !== 'undefined' && location.protocol === 'https:' && response.url.startsWith('http:'))
          ? response.url
          : undefined;
      const mime = response.headers.get('content-type') ?? '';
      if (/mpegurl/i.test(mime)) return { format: 'hls', ...(resolved ? { finalUrl: resolved } : {}) };
      if (/mp2t/i.test(mime)) return { format: 'mpegts', ...(resolved ? { finalUrl: resolved } : {}) };
      if (/flv/i.test(mime)) return { format: 'flv', ...(resolved ? { finalUrl: resolved } : {}) };
      if (/video\/mp4/i.test(mime)) return { format: 'file', ...(resolved ? { finalUrl: resolved } : {}) };
      if (!response.body) return resolved ? { finalUrl: resolved } : {};
      reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      while (size < 16) {
        const next = await reader.read();
        if (next.done) break;
        chunks.push(next.value);
        size += next.value.length;
      }
      const head = new Uint8Array(Math.min(size, 64));
      let offset = 0;
      for (const chunk of chunks) {
        const bytes = chunk.subarray(0, head.length - offset);
        head.set(bytes, offset);
        offset += bytes.length;
      }
      const format = sourceVideoFormat(head, mime);
      return { ...(format ? { format } : {}), ...(resolved ? { finalUrl: resolved } : {}) };
    } catch {
      return {};
    } finally {
      void reader?.cancel().catch(() => {});
      abort.abort();
      clearTimeout(timer);
      controller.signal.removeEventListener('abort', cancel);
    }
  }

  async function start(format: VideoFormat, streamUrl = activeUrl, forceNativeHls = false) {
    if (disposed) return;
    activeFormat = format;
    activeUrl = streamUrl;
    closeEngine();
    video.removeEventListener('error', nativeError);
    video.disableRemotePlayback = initialRemotePlayback;
    if (format === 'file') {
      video.addEventListener('error', nativeError);
      video.src = streamUrl;
      mode(t('customSources.playback.nativeDirect'));
      tryPlay();
      return;
    }
    if (format === 'mpegts' || format === 'flv') {
      const { default: mpegts } = await loadMpegts();
      if (disposed) return;
      // iPhone ManagedMediaSource requires an AirPlay alternative or disabled remote playback.
      video.disableRemotePlayback = true;
      if (!mpegts.isSupported()) {
        fail(t('customSources.playback.remuxUnsupported'));
        return;
      }
      const player = mpegts.createPlayer(
        { type: format, isLive: live, url: streamUrl },
        {
          enableStashBuffer: true,
          stashInitialSize: 128,
          autoCleanupSourceBuffer: true,
          autoCleanupMaxBackwardDuration: 30,
          autoCleanupMinBackwardDuration: 15,
          liveBufferLatencyChasing: live,
          liveBufferLatencyMaxLatency: 4,
          liveBufferLatencyMinRemain: 1.5,
        },
      );
      const decodeError = () => fail(t('customSources.playback.deviceCodecUnsupported'));
      video.addEventListener('error', decodeError);
      destroyEngine = () => {
        video.removeEventListener('error', decodeError);
        try {
          player.pause();
        } catch {}
        try {
          player.unload();
        } catch {}
        try {
          player.detachMediaElement();
        } catch {}
        try {
          player.destroy();
        } catch {}
      };
      player.on(mpegts.Events.ERROR, () => fail(t('customSources.playback.directFailed')));
      player.on(mpegts.Events.STATISTICS_INFO, (info: { speed?: number }) => {
        if (!disposed && typeof info?.speed === 'number' && Number.isFinite(info.speed)) {
          onStats({ speedBps: Math.max(0, info.speed * 1024) });
        }
      });
      player.attachMediaElement(video);
      player.load();
      tryPlay(player.play());
      mode(t('customSources.playback.remuxDirect'));
      return;
    }
    const canNativeHls = Boolean(video.canPlayType('application/vnd.apple.mpegurl'));
    const preferNativeHls = forceNativeHls || (!nativeFallback && canNativeHls && isAppleSafari());
    if (preferNativeHls) {
      triedNative = true;
      if (forceNativeHls) nativeFallback = true;
      video.addEventListener('error', nativeError);
      video.src = streamUrl;
      mode(t('customSources.playback.nativeHlsDirect'));
      tryPlay();
      return;
    }
    const { default: Hls } = await loadHls();
    if (disposed) return;
    if (!Hls.isSupported()) {
      if (!triedNative && canNativeHls) {
        await start('hls', streamUrl, true);
        return;
      }
      fail(t('customSources.playback.formatUnsupported'));
      return;
    }
    const player = new Hls({
      lowLatencyMode: live,
      startFragPrefetch: true,
      manifestLoadingTimeOut: 6000,
      manifestLoadingMaxRetry: 1,
      manifestLoadingRetryDelay: 300,
      levelLoadingTimeOut: 6000,
      levelLoadingMaxRetry: 1,
      fragLoadingTimeOut: 10000,
      fragLoadingMaxRetry: 1,
      fragLoadingRetryDelay: 300,
      maxBufferLength: live ? 12 : 24,
      maxMaxBufferLength: live ? 24 : 45,
      backBufferLength: live ? 15 : 60,
      ...(live ? { liveSyncDurationCount: 2, liveMaxLatencyDurationCount: 6 } : {}),
    });
    destroyEngine = () => {
      try {
        player.destroy();
      } catch {}
    };
    let mediaRecoveries = 0;
    player.on(Hls.Events.ERROR, (_event, data) => {
      if (disposed) return;
      const code = data.response?.code;
      // On manifest CORS block (code === 0), jump straight to native HLS without wasting a doomed XHR retry.
      if (
        data.type === Hls.ErrorTypes.NETWORK_ERROR &&
        code === 0 &&
        !triedNative &&
        canNativeHls &&
        (data.fatal || data.details === Hls.ErrorDetails.MANIFEST_LOAD_ERROR)
      ) {
        void start('hls', streamUrl, true);
        return;
      }
      if (!data.fatal) return;
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR && mediaRecoveries < 2) {
        mediaRecoveries++;
        player.recoverMediaError();
        return;
      }
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
        if (typeof code === 'number' && code >= 400) {
          fail(t('customSources.playback.sourceStatusError', { status: code }));
        } else if (String(data.details ?? '').includes('TimeOut')) {
          fail(t('customSources.playback.sourceTimeout'));
        } else if (code === 0) {
          fail(t('customSources.playback.crossOriginBlocked'));
        } else {
          fail(t('customSources.playback.connectionFailed'));
        }
        return;
      }
      if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
        fail(t('customSources.playback.lineCodecUnsupported'));
        return;
      }
      fail();
    });
    const updateTracks = () => {
      if (disposed) return;
      tracks({
        qualities: player.levels.map((level, value) => ({
          value,
          label: level.name || (level.height ? level.height + 'p' : Math.round(level.bitrate / 1000) + ' kbps'),
        })),
        audio: player.audioTracks.map((track, value) => ({
          value,
          label: track.name || track.lang || t('customSources.playback.audioTrackNumber', { number: value + 1 }),
        })),
        quality: (value) => {
          player.currentLevel = value;
        },
        audioTrack: (value) => {
          player.audioTrack = value;
        },
      });
    };
    player.on(Hls.Events.MANIFEST_PARSED, () => {
      updateTracks();
      tryPlay();
    });
    player.on(Hls.Events.AUDIO_TRACKS_UPDATED, updateTracks);
    player.on(Hls.Events.FRAG_LOADED, (_event, data) => {
      if (disposed) return;
      const stats = data.frag?.stats;
      const loaded = stats?.loaded ?? stats?.total ?? 0;
      const ms = stats?.loading ? stats.loading.end - stats.loading.start : 0;
      if (loaded > 0 && ms > 0) {
        onStats({ speedBps: (loaded / ms) * 1000 });
      } else if (typeof player.bandwidthEstimate === 'number' && Number.isFinite(player.bandwidthEstimate)) {
        onStats({ speedBps: player.bandwidthEstimate / 8 });
      }
    });
    player.loadSource(streamUrl);
    player.attachMedia(video);
    mode(t('customSources.playback.deviceHlsDirect'));
  }

  function nativeError() {
    video.removeEventListener('error', nativeError);
    if (nativeFallback || activeFormat === 'file') {
      fail(t('customSources.playback.crossOriginBlocked'));
      return;
    }
    nativeFallback = true;
    void probe()
      .then(({ format, finalUrl }) => start(format ?? 'hls', finalUrl ?? activeUrl))
      .catch(() => fail());
  }
  const parsed = new URL(url);
  const pathname = parsed.pathname;
  const search = parsed.search;
  const known: VideoFormat | undefined =
    /\.flv$/i.test(pathname) || /[=&]flv(?:&|$)/i.test(search)
      ? 'flv'
      : /\.ts$/i.test(pathname)
        ? 'mpegts'
        : /\.(?:mp4|m4v|webm|mkv|mov|avi)$/i.test(pathname)
          ? 'file'
          : /\.m3u8$/i.test(pathname) || /m3u8/i.test(search)
            ? 'hls'
            : undefined;
  if (known !== 'file') preloadVideoEngines();
  // On Apple Safari native HLS, skip CORS-sensitive probe on extensionless live URLs unless likely FLV;
  // nativeError falls back to probe + MSE if the stream is actually FLV/TS.
  const likelyFlvRedirect = /\/(?:huya|douyu|yy)\//i.test(pathname);
  const skipProbeForNativeHls =
    !known &&
    kind === 'hls' &&
    !likelyFlvRedirect &&
    isAppleSafari() &&
    Boolean(video.canPlayType('application/vnd.apple.mpegurl'));
  void (
    known
      ? start(known)
      : skipProbeForNativeHls
        ? start('hls')
        : probe().then(({ format, finalUrl }) => start(format ?? (kind === 'file' ? 'file' : 'hls'), finalUrl ?? url))
  ).catch(() => fail());
  return () => {
    disposed = true;
    controller.abort();
    closeEngine();
    video.removeEventListener('error', nativeError);
    video.disableRemotePlayback = initialRemotePlayback;
  };
}
