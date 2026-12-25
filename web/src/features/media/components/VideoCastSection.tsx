import { useCallback, useRef, useSyncExternalStore } from 'react';
import { t } from '../../../shared/i18n/index.ts';
import type { MediaPlayer } from '../services/player.ts';
import { SourceCastControls } from '../../sources/components/SourceCastControls.tsx';

export function VideoCastSection({ player, title }: { player: MediaPlayer; title: string }) {
  const subscribe = useCallback(
    (notify: () => void) => {
      player.addEventListener('change', notify);
      player.subtitleControls?.addEventListener('change', notify);
      return () => {
        player.removeEventListener('change', notify);
        player.subtitleControls?.removeEventListener('change', notify);
      };
    },
    [player],
  );
  useSyncExternalStore(subscribe, () => {
    const subtitle = player.castSubtitle;
    return [
      player.isWebVideo ? '1' : '0',
      player.video ? '1' : '0',
      player.castStreamUrl ?? '',
      player.castStreamKind ?? '',
      subtitle?.url ?? '',
      subtitle?.label ?? '',
      subtitle?.language ?? '',
      player.video?.disableRemotePlayback ? '1' : '0',
    ].join('|');
  });
  const mediaRef = useRef<HTMLVideoElement | null>(player.video ?? null);
  mediaRef.current = player.video ?? null;
  const streamUrl = player.castStreamUrl;
  if (!player.isWebVideo || !streamUrl || !player.video) return null;
  const subtitle = player.castSubtitle;
  return (
    <div className="media-video-cast">
      <p className="media-video-more-label">{t('customMedia.cast')}</p>
      <SourceCastControls
        media={mediaRef}
        url={streamUrl}
        kind={player.castStreamKind ?? 'file'}
        title={title}
        subtitleUrl={subtitle?.url}
        subtitleLabel={subtitle?.label}
        subtitleLanguage={subtitle?.language}
        remoteDisabled={Boolean(player.video.disableRemotePlayback)}
      />
    </div>
  );
}
