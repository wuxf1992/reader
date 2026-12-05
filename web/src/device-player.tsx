import './styles/theme-tokens.css';
import './styles/reader.css';
import './styles/glass.css';
import './features/sources/styles/device-player.css';
import { createRoot } from 'react-dom/client';
import { useEffect, useState } from 'react';
import { SourcePlaybackPlayer } from './features/sources/components/SourcePlaybackPlayer.tsx';
import { readDevicePlayback } from './features/sources/device-playback.ts';
import { safeHttpUrl } from './features/sources/source-search-bridge.ts';

function DevicePlayer() {
  const [playback, setPlayback] = useState<ReturnType<typeof readDevicePlayback>>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();
    const timeout = window.setTimeout(() => controller.abort(), 8000);
    async function load() {
      try {
        let value = readDevicePlayback(window.location.hash);
        if (value.info) {
          try {
            const response = await fetch(value.info, { signal: controller.signal, credentials: 'omit' });
            if (response.ok) {
              const metadata = (await response.json()) as { url?: unknown };
              const url = safeHttpUrl(metadata.url, 8192);
              if (url) value = { ...value, url };
            }
          } catch {
            /* Metadata is optional; the source remains directly playable. */
          }
        }
        if (!disposed) setPlayback(value);
      } catch (reason) {
        if (!disposed) setError(reason instanceof Error ? reason.message : '播放地址无效。');
      } finally {
        clearTimeout(timeout);
        if (!disposed) setLoading(false);
      }
    }
    void load();
    return () => {
      disposed = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, []);
  return (
    <main className="device-player-page">
      <header className="device-player-intro">
        <h1>设备直连播放</h1>
        <p>视频由设备直接读取，Reader 只解析地址。关闭此页面可返回 Reader 换台。</p>
      </header>
      {loading && <p role="status">正在解析播放信息…</p>}
      {error && <p role="alert">{error}</p>}
      {playback && <SourcePlaybackPlayer playback={playback} baseUrl={window.location.origin} liveMode />}
    </main>
  );
}

createRoot(document.getElementById('device-player')!).render(<DevicePlayer />);
