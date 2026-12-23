import { t, useI18n } from '../../shared/i18n/index.ts';
import { useState } from 'react';
import { LibraryPlayerClient, SourcePlayerClient } from './player-client.ts';
import { LivePlayerView } from './LivePlayerView.tsx';
import { VodPlayerView } from './VodPlayerView.tsx';
import './video-player.css';

function initialClient() {
  return new URLSearchParams(location.hash.slice(1)).has('library')
    ? new LibraryPlayerClient(location.hash)
    : new SourcePlayerClient(location.hash);
}

/** Routes Live TV to the TVBox-style immersive player and VOD/Library to the standard video player. */
export function VideoPlayerPage() {
  useI18n();
  const [state] = useState(() => {
    try {
      return { client: initialClient() };
    } catch (e) {
      return { error: e instanceof Error ? e.message : t('customMedia.invalidPlaybackUrl') };
    }
  });
  const client = state.client;
  const [mode, setMode] = useState<'live' | 'vod'>(() =>
    client instanceof SourcePlayerClient && client.initial.mode === 'live' ? 'live' : 'vod',
  );

  if (!client) {
    return (
      <main className="vod-workspace">
        <p className="vod-empty" role="alert">
          {state.error || t('customMedia.invalidPlaybackUrlReturnReaderOpenAgain')}
        </p>
      </main>
    );
  }

  if (mode === 'live' && client instanceof SourcePlayerClient) {
    return (
      <LivePlayerView
        client={client}
        onSwitchToVod={() => {
          if (client.base) location.assign(client.base + '/#/tv');
          else setMode('vod');
        }}
      />
    );
  }

  if (client instanceof SourcePlayerClient) {
    return (
      <VodPlayerView
        client={client}
        onSwitchToLive={() => {
          if (client.base) location.assign(client.base + '/#/tv?tab=live');
          else setMode('live');
        }}
      />
    );
  }
  return <VodPlayerView client={client} />;
}
