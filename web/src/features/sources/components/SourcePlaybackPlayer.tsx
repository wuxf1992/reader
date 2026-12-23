import { t, useI18n } from '../../../shared/i18n/index.ts';
import { useEffect, useRef, useState } from 'react';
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
}) {
  useI18n();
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
        setAudioError(t('customSources.playback.audioConnectionFailed')),
      );
  }, [audio, url, playback.kind]);
  if (audio && url) {
    return (
      <section className="sources-card source-player-card">
        <div className="source-playback-head">
          <h2>{playback.title}</h2>
          {onClose && (
            <button type="button" onClick={onClose}>
              {t('common.action.close')}
            </button>
          )}
        </div>
        <audio
          ref={element}
          className={compactAudio ? 'source-bridge-audio' : 'source-audio'}
          aria-label={playback.title}
          src={playback.kind === 'hls' ? undefined : url}
          autoPlay
          controls
          onPlaying={() => setAudioError('')}
          onError={
            playback.kind === 'hls' ? undefined : () => setAudioError(t('customSources.playback.audioConnectionFailed'))
          }
        />
        {audioError && <p role="alert">{audioError}</p>}
      </section>
    );
  }
  return (
    <section className="source-handoff-bar" aria-label={playback.title}>
      {target ? (
        <>
          <div className="source-handoff-meta">
            <strong>{playback.title}</strong>
            <span role="status">
              {liveMode || playback.mode === 'live' ? t('customSources.openingLive') : t('customSources.openingVideo')}
            </span>
          </div>
          <div className="source-handoff-actions">
            <a className="button primary" href={target}>
              {t('customSources.playback.openPlayer')}
            </a>
            {onClose && (
              <button type="button" className="button" onClick={onClose}>
                {t('common.action.close')}
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <p role="alert">{t('customSources.playback.httpPlayerNotConfigured')}</p>
          {onClose && (
            <button type="button" className="button" onClick={onClose}>
              {t('common.action.close')}
            </button>
          )}
        </>
      )}
    </section>
  );
}
