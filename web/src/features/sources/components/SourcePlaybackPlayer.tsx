import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ExtensionPage } from '../../../api/sources.ts';
import { safeHttpUrl } from '../source-search-bridge.ts';
import { devicePlaybackUrl, navigateToVideo } from '../device-playback.ts';
import { playSourceVideo } from '../source-video.ts';
import '../styles/playback.css';

/** Video entries all hand off to the shared player; audio keeps its compact inline controls. */
export function SourcePlaybackPlayer({
  playback,
  baseUrl,
  compactAudio = false,
  onClose,
  liveMode = false,
}: {
  playback: NonNullable<ExtensionPage['playback']>;
  baseUrl: string;
  compactAudio?: boolean;
  liveMode?: boolean;
  onClose?: () => void;
  onEnded?: () => void;
  onPlaybackFailed?: () => void;
  controlsExtra?: ReactNode;
  fullscreenExtra?: ReactNode;
  drawerOpen?: boolean;
  onToggleDrawer?: (open?: boolean) => void;
  drawerOverlay?: ReactNode;
  onSwipeChannel?: (delta: number) => void;
}) {
  const audio = compactAudio || playback.kind === 'audio';
  const element = useRef<HTMLAudioElement>(null);
  const [audioError, setAudioError] = useState('');
  const url = safeHttpUrl(playback.url, 8192);
  const target = audio
    ? ''
    : devicePlaybackUrl({ ...playback, mode: playback.mode ?? (liveMode ? 'live' : 'vod') }, baseUrl);
  useEffect(() => {
    if (target) navigateToVideo(target);
  }, [target]);
  useEffect(() => {
    setAudioError('');
    if (audio && url && playback.kind === 'hls' && element.current)
      return playSourceVideo(element.current as unknown as HTMLVideoElement, url, 'hls', false, () =>
        setAudioError('无法直连音频源，请换线路或打开源地址。'),
      );
  }, [audio, url, playback.kind]);
  return (
    <section className="sources-card source-player-card">
      <div className="source-playback-head">
        <h2>{playback.title}</h2>
        {onClose && (
          <button type="button" onClick={onClose}>
            关闭
          </button>
        )}
      </div>
      {audio && url ? (
        <audio
          ref={element}
          className={compactAudio ? 'source-bridge-audio' : 'source-audio'}
          aria-label={playback.title}
          src={playback.kind === 'hls' ? undefined : url}
          autoPlay
          controls
          onError={() => setAudioError('无法直连音频源，请换线路或打开源地址。')}
        />
      ) : target ? (
        <>
          <p role="status">正在打开{liveMode || playback.mode === 'live' ? '直播' : '点播'}播放器…</p>
          <a className="button primary" href={target}>
            进入播放器
          </a>
        </>
      ) : (
        <p role="alert">当前未配置 HTTP 播放入口，请更新 Reader 后重试。</p>
      )}
      {audioError && <p role="alert">{audioError}</p>}
    </section>
  );
}
