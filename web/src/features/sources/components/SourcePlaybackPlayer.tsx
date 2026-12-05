import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ExtensionPage } from '../../../api/sources.ts';
import { safeHttpUrl } from '../source-search-bridge.ts';
import { Button } from '../../../ui/toolkit.tsx';
import { SourceCastControls } from './SourceCastControls.tsx';
import { devicePlaybackUrl } from '../device-playback.ts';
import { playSourceVideo } from '../source-video.ts';
import '../styles/playback.css';

type VideoFit = 'contain' | 'cover' | 'fill';
const FIT_STORAGE_KEY = 'reader.tv.videoFit';
const FIT_LABELS: Record<VideoFit, string> = {
  contain: '适应',
  cover: '铺满',
  fill: '拉伸',
};
const FIT_ORDER: VideoFit[] = ['contain', 'cover', 'fill'];

function readInitialFit(): VideoFit {
  try {
    const saved = window.localStorage.getItem(FIT_STORAGE_KEY);
    if (saved === 'contain' || saved === 'cover' || saved === 'fill') return saved;
  } catch {}
  return 'contain';
}

function detectPlatform() {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  return {
    safari: /Safari/i.test(ua) && !/Chrome|Chromium|CriOS|FxiOS|Edg|OPR|OPiOS|Android/i.test(ua),
    android: /Android/i.test(ua),
    ios: /iPhone|iPad|iPod/i.test(ua),
    mac: /Macintosh/i.test(ua) && !/iPhone|iPad|iPod/i.test(ua),
    win: /Windows/i.test(ua),
  };
}

function buildPlayerLinks(url: string, title: string): Array<{ label: string; href: string }> {
  const { android, ios, mac, win } = detectPlatform();
  const parsed = new URL(url);
  parsed.hash = '';
  const cleanUrl = parsed.href;
  const encoded = encodeURIComponent(cleanUrl);
  if (android) {
    const stripped = cleanUrl.replace(/^https?:\/\//i, '');
    const scheme = parsed.protocol === 'https:' ? 'https' : 'http';
    return [
      {
        label: '手机播放器',
        href: `intent://${stripped}#Intent;scheme=${scheme};type=video/*;S.title=${encodeURIComponent(title)};end`,
      },
      { label: 'VLC', href: `vlc://${cleanUrl}` },
    ];
  }
  if (ios) {
    return [
      { label: 'VLC', href: `vlc-x-callback://x-callback-url/stream?url=${encoded}` },
      { label: 'Infuse', href: `infuse://x-callback-url/play?url=${encoded}` },
      { label: 'nPlayer', href: `nplayer-${cleanUrl}` },
    ];
  }
  if (mac) {
    return [
      { label: 'IINA', href: `iina://weblink?url=${encoded}` },
      { label: 'VLC', href: `vlc://${cleanUrl}` },
      { label: 'Infuse', href: `infuse://x-callback-url/play?url=${encoded}` },
    ];
  }
  if (win) {
    return [
      { label: 'PotPlayer', href: `potplayer://${cleanUrl}` },
      { label: 'VLC', href: `vlc://${cleanUrl}` },
    ];
  }
  return [{ label: 'VLC', href: `vlc://${cleanUrl}` }];
}

export function SourcePlaybackPlayer({
  playback,
  baseUrl,
  compactAudio = false,
  onClose,
  onEnded,
  onPlaybackFailed,
  controlsExtra,
  fullscreenExtra,
  liveMode = false,
  drawerOpen = false,
  onToggleDrawer,
  drawerOverlay,
  onSwipeChannel,
}: {
  playback: NonNullable<ExtensionPage['playback']>;
  baseUrl: string;
  compactAudio?: boolean;
  onClose?: () => void;
  onEnded?: () => void;
  onPlaybackFailed?: () => void;
  controlsExtra?: ReactNode;
  fullscreenExtra?: ReactNode;
  liveMode?: boolean;
  drawerOpen?: boolean;
  onToggleDrawer?: (open?: boolean) => void;
  drawerOverlay?: ReactNode;
  onSwipeChannel?: (delta: number) => void;
}) {
  const media = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [copied, setCopied] = useState(false);
  const [fitMode, setFitMode] = useState<VideoFit>(readInitialFit);
  const [webFullscreen, setWebFullscreen] = useState(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const failedNotified = useRef(false);
  const copyTimer = useRef<number | undefined>(undefined);
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const candidate = safeHttpUrl(playback.url, 8192);
  const serverOrigin = new URL(baseUrl || '/', window.location.href).origin;
  const url = candidate && new URL(candidate).origin !== serverOrigin ? candidate : '';
  const sourceUrl = url;
  const deviceUrl = devicePlaybackUrl(playback, baseUrl);
  const [engineMode, setEngineMode] = useState('');
  const isHttpSource = Boolean(url && url.startsWith('http:'));
  const insecure = window.location.protocol === 'https:' && sourceUrl.startsWith('http:');
  const kind = compactAudio ? 'audio' : playback.kind;
  const playerLinks = url ? buildPlayerLinks(url, playback.title) : [];
  const directLabel = detectPlatform().safari ? 'Safari 直接播放' : '浏览器直接播放';

  function cycleFit() {
    const next = FIT_ORDER[(FIT_ORDER.indexOf(fitMode) + 1) % FIT_ORDER.length]!;
    setFitMode(next);
    try {
      window.localStorage.setItem(FIT_STORAGE_KEY, next);
    } catch {}
  }

  async function toggleFullscreen() {
    const doc = document as Document & {
      webkitFullscreenElement?: Element | null;
      webkitExitFullscreen?: () => Promise<void> | void;
    };
    const fsElement = doc.fullscreenElement ?? doc.webkitFullscreenElement;
    if (fsElement) {
      try {
        await (doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.());
      } catch {}
      try {
        (screen.orientation as { unlock?: () => void } | undefined)?.unlock?.();
      } catch {}
      return;
    }
    const target = stage.current as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | null;
    if (target?.requestFullscreen) {
      try {
        await target.requestFullscreen();
        try {
          await (screen.orientation as { lock?: (mode: string) => Promise<void> } | undefined)?.lock?.('landscape');
        } catch {}
        return;
      } catch {}
    }
    const video = media.current as (HTMLVideoElement & { webkitEnterFullscreen?: () => void }) | null;
    if (video?.webkitEnterFullscreen) {
      try {
        video.webkitEnterFullscreen();
        return;
      } catch {}
    }
    setWebFullscreen((prev) => !prev);
  }

  useEffect(() => {
    const sync = () => {
      const doc = document as Document & { webkitFullscreenElement?: Element | null };
      const active = Boolean(doc.fullscreenElement ?? doc.webkitFullscreenElement);
      setNativeFullscreen(active);
      if (!active) {
        try {
          (screen.orientation as { unlock?: () => void } | undefined)?.unlock?.();
        } catch {}
      }
    };
    document.addEventListener('fullscreenchange', sync);
    document.addEventListener('webkitfullscreenchange', sync);
    return () => {
      document.removeEventListener('fullscreenchange', sync);
      document.removeEventListener('webkitfullscreenchange', sync);
    };
  }, []);

  useEffect(() => {
    if (!webFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (drawerOpen) onToggleDrawer?.(false);
        else setWebFullscreen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [webFullscreen, drawerOpen, onToggleDrawer]);

  function copyAddress() {
    if (!url || !navigator.clipboard?.writeText) return;
    void navigator.clipboard.writeText(url).then(
      () => {
        setCopied(true);
        window.clearTimeout(copyTimer.current);
        copyTimer.current = window.setTimeout(() => setCopied(false), 2000);
      },
      () => {},
    );
  }

  useEffect(() => {
    setCopied(false);
    setWebFullscreen(false);
    window.clearTimeout(copyTimer.current);
    failedNotified.current = false;
    return () => {
      window.clearTimeout(copyTimer.current);
    };
  }, [url, playback.path]);

  useEffect(() => {
    setError('');
    setEngineMode('');
    if (kind === 'audio' || insecure || !url || !media.current) return;
    const video = media.current;
    const close = playSourceVideo(
      video,
      url,
      kind,
      liveMode,
      (message) => {
        setError(message || '无法直连视频源，可能受跨域、编码或源站限制。请换线路或使用本机播放器。');
        if (!failedNotified.current) {
          failedNotified.current = true;
          onPlaybackFailed?.();
        }
      },
      setEngineMode,
    );
    const ended = () => onEnded?.();
    video.addEventListener('ended', ended);
    return () => {
      close();
      video.removeEventListener('ended', ended);
      video.removeAttribute('src');
      video.load();
    };
  }, [kind, url, insecure, liveMode]);

  const problem = !url ? '播放地址不可用，请重新选择这一集。' : insecure ? '' : error;
  const Title = compactAudio ? 'strong' : 'h2';
  const isFullscreen = nativeFullscreen || webFullscreen;
  return (
    <section
      className={compactAudio ? 'source-bridge-panel' : 'sources-card source-player-card'}
      aria-label={compactAudio ? playback.title : undefined}
    >
      <div className="source-playback-head">
        <div className="source-playback-title-wrap">
          <Title>{playback.title}</Title>
          {url && (
            <span className={'source-proto-badge ' + (isHttpSource ? 'is-http' : 'is-https')}>
              {isHttpSource ? 'HTTP' : 'HTTPS'}
            </span>
          )}
        </div>
        {onClose && (
          <Button type="button" className="source-close-btn" aria-label="关闭播放器" onClick={onClose}>
            ✕
          </Button>
        )}
      </div>

      {url && insecure && (
        <div className="source-http-stage" role="region" aria-label="HTTP 播放方式选择">
          <p className="source-http-stage-title">HTTP 视频可尝试在新页面播放</p>
          <div className="source-http-primary-row">
            <a className="button primary" href={deviceUrl || url} target="_blank" rel="noopener noreferrer">
              {deviceUrl ? '设备直连播放' : directLabel}
            </a>
            {deviceUrl && (
              <a className="button" href={url} target="_blank" rel="noopener noreferrer">
                Safari / 浏览器打开源地址
              </a>
            )}
          </div>
          <p className="source-http-stage-title">
            新页面由设备直接读取视频，TS / FLV 在设备端转封装。Reader 不传输视频；切台请返回 Reader。
          </p>
          <div className="source-http-apps" aria-label="唤醒本机播放器">
            <span className="source-http-apps-label">本机播放器直连：</span>
            {playerLinks.map((item) => (
              <a key={item.label} className="source-app-chip" href={item.href}>
                {item.label}
              </a>
            ))}
            <button type="button" className="source-app-chip" onClick={copyAddress}>
              {copied ? '已复制' : '复制地址'}
            </button>
          </div>
        </div>
      )}

      {url &&
        !insecure &&
        (kind === 'audio' ? (
          <audio
            className={compactAudio ? 'source-bridge-audio' : 'source-audio'}
            aria-label={playback.title}
            src={sourceUrl}
            autoPlay
            controls
            onError={() => setError('无法直连音频源。请换一集或打开源地址播放。')}
          />
        ) : (
          <div
            ref={stage}
            className={'source-video-stage' + (webFullscreen ? ' is-web-fullscreen' : '')}
            data-fit={fitMode}
            onTouchStart={(event) => {
              if (!isFullscreen || !liveMode || drawerOpen || event.touches.length !== 1) return;
              touchStart.current = { x: event.touches[0]!.clientX, y: event.touches[0]!.clientY };
            }}
            onTouchEnd={(event) => {
              if (!isFullscreen || !liveMode || drawerOpen || !touchStart.current) return;
              const touch = event.changedTouches[0];
              const start = touchStart.current;
              touchStart.current = null;
              if (!touch) return;
              const dy = touch.clientY - start.y;
              const dx = touch.clientX - start.x;
              if (Math.abs(dy) > 56 && Math.abs(dy) > Math.abs(dx) * 1.4) onSwipeChannel?.(dy < 0 ? 1 : -1);
              else if (dx > 64 && Math.abs(dx) > Math.abs(dy) * 1.4) onToggleDrawer?.(true);
            }}
          >
            <video
              ref={media}
              className={`source-video fit-${fitMode}`}
              aria-label={playback.title}
              autoPlay
              controls
              playsInline
            />
            {isFullscreen && liveMode && drawerOverlay}
            {isFullscreen && (
              <div className="source-video-overlay">
                <strong className="source-video-overlay-title">{playback.title}</strong>
                <div className="source-video-overlay-actions">
                  {liveMode && onToggleDrawer && (
                    <Button type="button" onClick={() => onToggleDrawer(!drawerOpen)}>
                      {drawerOpen ? '收起' : '频道'}
                    </Button>
                  )}
                  {fullscreenExtra}
                  <Button type="button" onClick={cycleFit}>
                    {FIT_LABELS[fitMode]}
                  </Button>
                </div>
                <Button
                  type="button"
                  className="source-overlay-exit"
                  aria-label="退出全屏"
                  onClick={() => {
                    onToggleDrawer?.(false);
                    if (nativeFullscreen) void toggleFullscreen();
                    else setWebFullscreen(false);
                  }}
                >
                  退出
                </Button>
              </div>
            )}
          </div>
        ))}

      {url && kind !== 'audio' && (
        <div className="source-video-bar" role="toolbar" aria-label="播放控制">
          {controlsExtra}
          {!insecure && (
            <>
              <Button type="button" onClick={cycleFit}>
                画面：{FIT_LABELS[fitMode]}
              </Button>
              <Button type="button" onClick={() => setWebFullscreen((prev) => !prev)}>
                {webFullscreen ? '退出网页全屏' : '网页全屏'}
              </Button>
              <Button type="button" onClick={() => void toggleFullscreen()}>
                {nativeFullscreen ? '退出全屏' : '系统全屏'}
              </Button>
            </>
          )}
        </div>
      )}

      {engineMode && !problem && (
        <p className="source-http-stage-title" role="status">
          {engineMode}
        </p>
      )}
      {problem && (
        <p className="source-playback-error" role="alert">
          {problem}
        </p>
      )}

      {url && kind !== 'audio' && (
        <details className="source-more-tools">
          <summary>投屏 / 外部打开</summary>
          <div className="source-more-tools-body">
            {!insecure && (
              <SourceCastControls media={media} url={url} kind={kind} title={playback.title} relaying={false} />
            )}
            <div className="source-http-apps">
              <a className="source-app-chip" href={url} target="_blank" rel="noopener noreferrer">
                打开源地址播放
              </a>
              {playerLinks.map((item) => (
                <a key={item.label} className="source-app-chip" href={item.href}>
                  {item.label}
                </a>
              ))}
              <button type="button" className="source-app-chip" onClick={copyAddress}>
                {copied ? '已复制' : '复制地址'}
              </button>
            </div>
          </div>
        </details>
      )}

      {url && kind === 'audio' && (
        <a href={url} target="_blank" rel="noopener noreferrer">
          打开源地址播放
        </a>
      )}
    </section>
  );
}
