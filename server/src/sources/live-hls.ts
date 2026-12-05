import { spawn } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { AppError } from '../lib/errors.ts';
import { upstreamError } from './public-http.ts';

let active = 0;

/** Feed only validated HTTP bytes to FFmpeg; the demuxer cannot open network URLs. */
export async function createLiveHls(input: Readable, format: 'mpegts' | 'flv', signal: AbortSignal) {
  if (active >= 4) {
    input.destroy();
    throw new AppError(503, 'RELAY_BUSY', '直播转发繁忙，请稍后重试');
  }
  active++;
  let directory: string;
  try {
    directory = await mkdtemp(join(tmpdir(), 'reader-live-'));
  } catch (error) {
    active--;
    input.destroy();
    throw error;
  }
  const child = spawn(
    process.env.MEDIA_FFMPEG_PATH || 'ffmpeg',
    [
      '-nostdin',
      '-hide_banner',
      '-loglevel',
      'error',
      '-protocol_whitelist',
      'pipe',
      '-format_whitelist',
      format,
      '-fflags',
      '+genpts',
      '-analyzeduration',
      '1000000',
      '-probesize',
      '1048576',
      '-f',
      format,
      '-i',
      'pipe:0',
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-c:v',
      'copy',
      '-c:a',
      'aac',
      '-f',
      'hls',
      '-hls_time',
      '2',
      '-hls_list_size',
      '6',
      '-hls_flags',
      'delete_segments+temp_file',
      '-hls_delete_threshold',
      '2',
      '-hls_segment_filename',
      join(directory, 'segment%d.ts'),
      join(directory, 'index.m3u8'),
    ],
    { stdio: ['pipe', 'ignore', 'ignore'], windowsHide: true },
  );
  let stopped = false;
  let exited = false;
  let failed = false;
  let touched = Date.now();
  let cleanup: Promise<void> | undefined;
  let monitoring = false;
  const closed = new Promise<void>((resolve) =>
    child.once('close', () => {
      exited = true;
      resolve();
    }),
  );
  const stop = () => {
    if (cleanup) return cleanup;
    stopped = true;
    clearInterval(monitor);
    signal.removeEventListener('abort', stop);
    input.destroy();
    child.stdin.destroy();
    child.kill('SIGKILL');
    cleanup = closed.then(async () => {
      active--;
      await rm(directory, { recursive: true, force: true });
    });
    // Timer/abort callbacks have no caller to receive cleanup failures.
    void cleanup.catch(() => {});
    return cleanup;
  };
  child.on('error', () => {
    failed = true;
    void stop();
  });
  child.on('exit', (code) => {
    failed = code !== 0;
    if (failed) void stop();
  });
  child.stdin.on('error', () => {
    if (!exited) void stop();
  });
  input.on('error', () => {
    failed = true;
    void stop();
  });
  const monitor = setInterval(() => {
    if (monitoring || stopped) return;
    if (Date.now() - touched > 45_000) {
      void stop();
      return;
    }
    monitoring = true;
    void readdir(directory)
      .then((files) => Promise.all(files.map((file) => stat(join(directory, file)).catch(() => ({ size: 0 })))))
      .then((files) => {
        if (files.reduce((sum, file) => sum + file.size, 0) > 64 * 1024 * 1024) void stop();
      })
      .catch(() => {
        void stop();
      })
      .finally(() => {
        monitoring = false;
      });
  }, 1000);
  monitor.unref();
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) void stop();
  else input.pipe(child.stdin);

  return {
    stop,
    async read(file: string): Promise<string | Readable> {
      if (stopped || failed || !/^(?:index\.m3u8|segment\d+\.ts)$/.test(file)) throw upstreamError();
      touched = Date.now();
      if (file !== 'index.m3u8') {
        try {
          return Readable.from([await readFile(join(directory, file))]);
        } catch {
          throw upstreamError();
        }
      }
      const deadline = Date.now() + 30_000;
      while (!stopped && !failed) {
        try {
          const playlist = await readFile(join(directory, file), 'utf8');
          if (playlist.includes('#EXTINF:')) return playlist;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') break;
        }
        if (exited || Date.now() >= deadline) break;
        await delay(100);
      }
      await stop();
      throw upstreamError();
    },
  };
}

export type LiveHls = Awaited<ReturnType<typeof createLiveHls>>;
