import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ExtensionPage } from '../../../api/sources.ts';
import { safeHttpUrl } from '../source-search-bridge.ts';
import type { ReaderApi } from '../../../api/client.ts';
import { ConfirmSheet } from '../../../ui/sheet.tsx';
import { Button } from '../../../ui/toolkit.tsx';
import { SourceCastControls } from './SourceCastControls.tsx';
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
  const links: Array<{ label: string; href: string }> = [];
  if (android) {
    const stripped = cleanUrl.replace(/^https?:\/\//i, '');
    const scheme = parsed.protocol === 'https:' ? 'https' : 'http';
    links.push({
      label: '手机播放器打开',
      href: `intent://${stripped}#Intent;scheme=${scheme};type=video/*;S.title=${encodeURIComponent(title)};end`,
    });
    links.push({ label: 'VLC 打开', href: `vlc://${cleanUrl}` });
  } else if (ios) {
    links.push({ label: 'VLC 打开', href: `vlc-x-callback://x-callback-url/stream?url=${encoded}` });
    links.push({ label: 'Infuse 打开', href: `infuse://x-callback-url/play?url=${encoded}` });
  } else if (mac) {
    links.push({ label: 'IINA 打开', href: `iina://weblink?url=${encoded}` });
    links.push({ label: 'VLC 打开', href: `vlc://${cleanUrl}` });
  } else if (win) {
    links.push({ label: 'PotPlayer 打开', href: `potplayer://${cleanUrl}` });
    links.push({ label: 'VLC 打开', href: `vlc://${cleanUrl}` });
  } else {
    links.push({ label: 'VLC 打开', href: `vlc://${cleanUrl}` });
  }
  return links;
}

export function SourcePlaybackPlayer({
  playback,
  baseUrl,
  compactAudio = false,
  api,
  onPlaybackFailed,
  fullscreenExtra,
}: {
  playback: NonNullable<ExtensionPage['playback']>;
  baseUrl: string;
  compactAudio?: boolean;
  api?: Pick<ReaderApi, 'confirmSourceRelay' | 'stopSourceRelay'>;
  onPlaybackFailed?: () => void;
  fullscreenExtra?: ReactNode;
}) {
  const media = useRef<HTMLVideoElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [relayPath, setRelayPath] = useState('');
  const [confirmRelay, setConfirmRelay] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [fitMode, setFitMode] = useState<VideoFit>(readInitialFit);
  const [webFullscreen, setWebFullscreen] = useState(false);
  const [nativeFullscreen, setNativeFullscreen] = useState(false);
  const generation = useRef(0);
  const failedNotified = useRef(false);
  const copyTimer = useRef<number | undefined>(undefined);
  const candidate = safeHttpUrl(playback.url, 8192);
  const serverOrigin = new URL(baseUrl || '/', window.location.href).origin;
  const url = candidate && new URL(candidate).origin !== serverOrigin ? candidate : '';
  const sourceUrl = relayPath ? baseUrl.replace(/\/$/, '') + relayPath : url;
  const isHttpSource = Boolean(url && url.startsWith('http:'));
  const insecure = window.location.protocol === 'https:' && sourceUrl.startsWith('http:');
  const kind = compactAudio ? 'audio' : playback.kind;
  const playerLinks = url ? buildPlayerLinks(url, playback.title) : [];

  function updateFit(next: VideoFit) {
    setFitMode(next);
    try {
      window.localStorage.setItem(FIT_STORAGE_KEY, next);
    } catch {}
  }

  function cycleFit() {
    const index = FIT_ORDER.indexOf(fitMode);
    updateFit(FIT_ORDER[(index + 1) % FIT_ORDER.length]!);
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
    const target = stage.current as
      | (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void })
      | null;
    if (target?.requestFullscreen) {
      try {
        await target.requestFullscreen();
        try {
          await (screen.orientation as { lock?: (mode: string) => Promise<void> } | undefined)?.lock?.('landscape');
        } catch {}
        return;
      } catch {}
    } else if (target?.webkitRequestFullscreen) {
      try {
        await target.webkitRequestFullscreen();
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
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setWebFullscreen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [webFullscreen]);

  function startRelay() {
    if (!api || busy) return;
    setBusy(true);
    const current = generation.current;
    void api
      .confirmSourceRelay(playback.path)
      .then((result) => {
        if (generation.current !== current) {
          void api.stopSourceRelay(result.path).catch(() => {});
          return;
        }
        if (!/^\/api\/v1\/sources\/relay\/[\w-]{24}\/[\w-]{24}$/.test(result.path)) throw new Error('转发链接无效');
        setRelayPath(result.path);
        setError('');
        setConfirmRelay(false);
      })
      .catch((reason: unknown) => {
        if (generation.current === current) {
          setError(reason instanceof Error ? reason.message : '转发失败，请重试');
          setConfirmRelay(false);
          setDismissed(true);
          if (!failedNotified.current) {
            failedNotified.current = true;
            onPlaybackFailed?.();
          }
        }
      })
      .finally(() => {
        if (generation.current === current) setBusy(false);
      });
  }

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
    setRelayPath('');
    setConfirmRelay(false);
    setDismissed(false);
    setBusy(false);
    setCopied(false);
    window.clearTimeout(copyTimer.current);
    failedNotified.current = false;
    return () => {
      generation.current++;
      window.clearTimeout(copyTimer.current);
    };
  }, [url, playback.path]);
  useEffect(
    () => () => {
      if (relayPath) void api?.stopSourceRelay(relayPath).catch(() => {});
    },
    [api, relayPath],
  );
  useEffect(() => {
    if (error && !insecure && url && api && !relayPath && !dismissed && !busy) setConfirmRelay(true);
  }, [error, insecure, url, api, relayPath, dismissed, busy]);
  useEffect(() => {
    setError('');
    if (kind === 'audio' || insecure) return;
    const video = media.current;
    if (!video || !url) return;
    video.scrollIntoView?.({ block: 'nearest' });
    let close = () => {};
    let disposed = false;
    const failed = () => {
      setError(
        relayPath
          ? '服务器转发也未能播放，请换一集或来源。'
          : '无法直连视频源，可能受跨域或源站限制。请换一集或打开源地址播放。',
      );
      if ((relayPath || !api) && !failedNotified.current) {
        failedNotified.current = true;
        onPlaybackFailed?.();
      }
    };
    if (kind === 'file' || video.canPlayType('application/vnd.apple.mpegurl')) {
      video.src = sourceUrl;
    } else {
      void import('hls.js')
        .then(({ default: Hls }) => {
          if (disposed) return;
          if (!Hls.isSupported()) {
            setError('当前浏览器不支持 HLS 播放。');
            return;
          }
          const player = new Hls();
          close = () => player.destroy();
          player.on(Hls.Events.ERROR, (_event, data) => {
            if (!disposed && data.fatal) failed();
          });
          player.loadSource(sourceUrl);
          player.attachMedia(video);
        })
        .catch(() => {
          if (!disposed) failed();
        });
    }
    video.addEventListener('error', failed);
    return () => {
      disposed = true;
      close();
      video.removeEventListener('error', failed);
      video.removeAttribute('src');
      video.load();
    };
  }, [kind, sourceUrl, url, insecure, relayPath]);
  const problem = !url ? '播放地址不可用，请重新选择这一集。' : insecure ? '' : error;
  const Title = compactAudio ? 'strong' : 'h2';
  const isFullscreen = nativeFullscreen || webFullscreen;
  return (
    <section
      className={compactAudio ? 'source-bridge-panel' : 'sources-card'}
      aria-label={compactAudio ? playback.title : undefined}
    >
      <div className="source-playback-head">
        <Title>{playback.title}</Title>
        {url && (
          <span className={'source-proto-badge ' + (isHttpSource ? 'is-http' : 'is-https')}>
            {isHttpSource ? 'HTTP' : 'HTTPS'}
          </span>
        )}
      </div>
      {relayPath && (
        <p className="source-relay-status" role="status">
          <span>服务器转发中（已确认），播放会消耗 Reader 服务器流量。</span>
          <Button
            onClick={() => {
              setRelayPath('');
              setDismissed(true);
            }}
          >
            恢复直连
          </Button>
        </p>
      )}
      {url && insecure && !relayPath && (
        <div className="source-http-chooser" role="region" aria-label="HTTP 播放方式选择">
          <p className="source-http-chooser-lead">
            此源为 <strong>HTTP</strong> 协议，当前 HTTPS 页面无法直接内嵌播放。请选择打开方式：
          </p>
          <div className="source-http-chooser-group">
            <div className="source-http-option">
              <strong>1. 手机 / 本机播放器（0 服务器流量，推荐）</strong>
              <div className="source-http-actions">
                {playerLinks.map((item) => (
                  <a key={item.label} className="source-choice-link" href={item.href}>
                    {item.label}
                  </a>
                ))}
                <Button type="button" onClick={copyAddress}>
                  {copied ? '已复制地址' : '复制地址'}
                </Button>
              </div>
            </div>
            <div className="source-http-option">
              <strong>2. 打开新网页直接播放（0 服务器流量）</strong>
              <div className="source-http-actions">
                <a className="source-choice-link" href={url} target="_blank" rel="noopener noreferrer">
                  打开新网页播放
                </a>
              </div>
              <small>iOS Safari 可直接全屏播放；桌面浏览器若触发下载请改用本机播放器。</small>
            </div>
            {api && (
              <div className="source-http-option">
                <strong>3. 服务器转发在当前页播放（消耗服务器流量）</strong>
                <div className="source-http-actions">
                  <Button type="button" disabled={busy} onClick={() => setConfirmRelay(true)}>
                    {busy ? '正在连接…' : '通过服务器转发播放'}
                  </Button>
                </div>
              </div>
            )}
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
          >
            <video
              ref={media}
              className={`source-video fit-${fitMode}`}
              aria-label={playback.title}
              autoPlay
              controls
              playsInline
            />
            {isFullscreen && (
              <div className="source-video-overlay">
                <strong className="source-video-overlay-title">{playback.title}</strong>
                <div className="source-video-overlay-actions">
                  {fullscreenExtra}
                  <Button type="button" onClick={cycleFit}>
                    画面：{FIT_LABELS[fitMode]}
                  </Button>
                  <Button
                    type="button"
                    onClick={() => {
                      if (nativeFullscreen) void toggleFullscreen();
                      else setWebFullscreen(false);
                    }}
                  >
                    退出全屏
                  </Button>
                </div>
              </div>
            )}
          </div>
        ))}
      {url && !insecure && kind !== 'audio' && (
        <div className="source-video-bar" role="toolbar" aria-label="画面与全屏控制">
          <div className="source-video-fit-group" role="group" aria-label="画面比例">
            {FIT_ORDER.map((mode) => (
              <Button
                key={mode}
                type="button"
                aria-pressed={fitMode === mode}
                onClick={() => updateFit(mode)}
              >
                {FIT_LABELS[mode]}
              </Button>
            ))}
          </div>
          <div className="source-video-fs-group">
            <Button type="button" onClick={() => setWebFullscreen((prev) => !prev)}>
              {webFullscreen ? '退出网页全屏' : '网页全屏'}
            </Button>
            <Button type="button" onClick={() => void toggleFullscreen()}>
              {nativeFullscreen ? '退出全屏' : '铺满全屏'}
            </Button>
          </div>
        </div>
      )}
      {problem && <p role="alert">{problem}</p>}
      {api && url && !relayPath && error && !insecure && (
        <Button disabled={busy} onClick={() => setConfirmRelay(true)}>
          尝试服务器转发
        </Button>
      )}
      {confirmRelay && api && (
        <ConfirmSheet
          title="是否通过服务器转发播放？"
          text="当前无法直连此视频源。继续将通过 Reader 服务器传输媒体，消耗服务器流量；转发也可能无法解决视频格式不兼容的问题。仅对本次播放生效。"
          confirmText={busy ? '正在连接…' : '继续转发播放'}
          cancelText="取消，保持直连"
          busy={busy}
          onCancel={() => {
            setConfirmRelay(false);
            setDismissed(true);
          }}
          onConfirm={() => startRelay()}
        />
      )}
      {url && !insecure && kind !== 'audio' && (
        <SourceCastControls media={media} url={url} kind={kind} title={playback.title} relaying={Boolean(relayPath)} />
      )}
      {url && !insecure && (
        <a href={url} target="_blank" rel="noopener noreferrer">
          打开源地址播放
        </a>
      )}
    </section>
  );
}
