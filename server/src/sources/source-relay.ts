import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { PassThrough, type Readable } from 'node:stream';
import { createUnzip } from 'node:zlib';
import { AppError, badRequest, notFound } from '../lib/errors.ts';

import type { PlaybackRequest } from './source-playback.ts';
import { playbackKind } from './source-playback.ts';
import { openPublicHttp, publicHttpUrl as publicUrl, upstreamError } from './public-http.ts';
import { createLiveHls, type LiveHls } from './live-hls.ts';
type Asset =
  | {
      url: URL;
      kind: 'hls' | 'file' | 'audio' | 'part';
      mime?: string;
      live?: Promise<LiveHls>;
    }
  | { local: LiveHls; file: string; kind: 'part' };
interface Session {
  owner: { userId: string; sourceId: string; authVersion: number };
  expires: number;
  assets: Map<string, Asset>;
  references: Map<string, string>;
  bytes: number;
  headers: Record<string, string>;
  controller: AbortController;
  timer: NodeJS.Timeout;
}

const PLAYLIST_LIMIT = 1024 * 1024;
const SESSION_LIMIT = 64;
const ASSET_LIMIT = 8192;
const token = () => randomBytes(18).toString('base64url');

const AUDIO_MIMES: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
};

function playbackMime(url: URL, kind: 'hls' | 'file' | 'audio'): string {
  if (kind === 'hls') return 'application/vnd.apple.mpegurl';
  if (kind === 'file') return 'video/mp4';
  const ext = /\.[a-z0-9]+$/i.exec(url.pathname)?.[0]?.toLowerCase();
  return (ext && AUDIO_MIMES[ext]) || 'audio/mpeg';
}

function sniffLiveStreamMime(head: Buffer, upstreamType: string, url: URL): string {
  if (head.length >= 3 && head[0] === 0x46 && head[1] === 0x4c && head[2] === 0x56) return 'video/x-flv';
  if (head.length >= 1 && head[0] === 0x47) return 'video/mp2t';
  if (/\.flv$/i.test(url.pathname)) return 'video/x-flv';
  if (/\.ts$/i.test(url.pathname)) return 'video/mp2t';
  if (upstreamType && !/^text\//i.test(upstreamType) && upstreamType !== 'application/octet-stream')
    return upstreamType;
  return 'video/mp2t';
}

async function peekReadable(response: IncomingMessage): Promise<{ head: Buffer; body: PassThrough }> {
  const encoding = String(response.headers['content-encoding'] ?? '').toLowerCase();
  const source: Readable = ['gzip', 'deflate'].includes(encoding) ? response.pipe(createUnzip()) : response;
  const first = await new Promise<Buffer>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const cleanup = () => {
      source.off('data', onData);
      source.off('end', onEnd);
      source.off('error', onError);
      if (source !== response) response.off('error', onError);
    };
    const onData = (chunk: Buffer | string) => {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(bytes);
      size += bytes.length;
      if (size < 64) return;
      source.pause();
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    const onEnd = () => {
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    source.on('data', onData);
    source.once('end', onEnd);
    source.once('error', onError);
    if (source !== response) response.once('error', onError);
  });
  const pass = new PassThrough();
  if (first.length) pass.write(first);
  if (!source.readableEnded) {
    source.pipe(pass);
    source.resume();
  } else {
    pass.end();
  }
  const fail = (err: Error) => pass.destroy(err);
  source.on('error', fail);
  if (source !== response) response.on('error', fail);
  pass.on('close', () => {
    source.off('error', fail);
    if (source !== response) response.off('error', fail);
    source.destroy();
    response.destroy();
  });
  return { head: first, body: pass };
}

async function readStreamText(stream: Readable, limit: number): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += bytes.length;
      if (size > limit) throw upstreamError();
      chunks.push(bytes);
    }
    return Buffer.concat(chunks)
      .toString('utf8')
      .replace(/^\uFEFF/, '');
  } finally {
    stream.destroy();
  }
}

export class SourceRelay {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly open = openPublicHttp) {}

  create(owner: Session['owner'], request: PlaybackRequest) {
    const url = publicUrl(request.url);
    const kind = request.kind ?? playbackKind(url);
    const id = token();
    const session: Session = {
      owner,
      expires: Date.now() + 3600_000,
      assets: new Map(),
      references: new Map(),
      bytes: 0,
      headers: relayHeaders(request.headers),
      controller: new AbortController(),
      timer: setTimeout(() => this.drop(id), 3600_000),
    };
    session.timer.unref();
    const asset = this.add(session, { url, kind, mime: playbackMime(url, kind) });
    for (const [old, entry] of this.sessions) if (entry.expires <= Date.now()) this.drop(old);
    if (this.sessions.size >= SESSION_LIMIT) this.drop(this.sessions.keys().next().value!);
    this.sessions.set(id, session);
    return { title: request.title, kind, path: `/api/v1/sources/relay/${id}/${asset}` };
  }

  async read(
    id: string,
    asset: string,
    mayPlay: (owner: Session['owner']) => boolean,
    range: string | undefined,
    signal: AbortSignal,
  ) {
    const session = this.sessions.get(id);
    const target = session?.assets.get(asset);
    if (!session || !target || session.expires <= Date.now() || !mayPlay(session.owner)) {
      if (session && (session.expires <= Date.now() || !mayPlay(session.owner))) this.drop(id);
      throw notFound('播放链接已失效，请重新选集', 'SOURCE_PLAYBACK_EXPIRED');
    }
    if ('local' in target) {
      return { status: 200, headers: { 'content-type': 'video/mp2t' }, body: await target.local.read(target.file) };
    }
    if (target.live) return this.livePlaylist(session, await target.live);
    if (range && !/^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(range))
      throw new AppError(416, 'SOURCE_PLAYBACK_RANGE', '视频不支持该分段范围');
    const { response, url } = await this.open(
      target.url,
      { ...session.headers, ...(range && target.kind !== 'hls' ? { Range: range } : {}) },
      target.kind === 'hls' ? session.controller.signal : signal,
    );
    const status = response.statusCode ?? 502;
    const headers = response.headers;
    if (status === 416) {
      response.destroy();
      return { status, headers: { 'content-range': header(headers['content-range']) }, body: '' };
    }
    if (status !== 200 && status !== 206) {
      response.destroy();
      throw upstreamError();
    }
    const type = header(headers['content-type']).split(';')[0]!.toLowerCase();
    const isM3uType = ['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl'].includes(type);
    if (target.kind === 'hls' || isM3uType) {
      const { head, body } = await peekReadable(response);
      const headText = head
        .subarray(0, 64)
        .toString('utf8')
        .replace(/^\uFEFF/, '')
        .trimStart();
      if (headText.startsWith('#EXTM3U')) {
        const playlist = await readStreamText(body, PLAYLIST_LIMIT);
        return {
          status: 200,
          headers: { 'content-type': 'application/vnd.apple.mpegurl' },
          body: rewritePlaylist(playlist, (value, isPlaylist) =>
            this.add(session, {
              url: publicUrl(value, url),
              kind: isPlaylist ? 'hls' : 'part',
            }),
          ),
        };
      }
      if (/(?:html|xml|javascript|json)/i.test(type) || /^<(?:!doctype|html|head|body|script|xml)/i.test(headText)) {
        body.destroy();
        throw upstreamError();
      }
      const mime = sniffLiveStreamMime(head, type, url);
      if (mime !== 'video/mp2t' && mime !== 'video/x-flv') {
        body.destroy();
        throw upstreamError();
      }
      if (target.live) {
        body.destroy();
        return this.livePlaylist(session, await target.live);
      }
      // A continuous TS/FLV response is not an HLS playlist, even with an HLS URL.
      target.live = createLiveHls(body, mime === 'video/x-flv' ? 'flv' : 'mpegts', session.controller.signal);
      return this.livePlaylist(session, await target.live);
    }
    const blockedType =
      target.kind === 'part'
        ? /(?:html|xml|javascript|json)/i.test(type)
        : /(?:^text\/|html|xml|javascript|image\/|json)/i.test(type);
    if (blockedType || (status === 206 && !/^bytes \d+-\d+\/(?:\d+|\*)$/.test(header(headers['content-range'])))) {
      response.destroy();
      throw upstreamError();
    }
    return {
      status,
      headers: {
        'content-type': target.mime ?? (target.kind === 'file' ? 'video/mp4' : 'application/octet-stream'),
        'accept-ranges': header(headers['accept-ranges']),
        'content-length': header(headers['content-length']),
        'content-range': header(headers['content-range']),
      },
      body: response,
    };
  }

  revoke(id: string, userId: string): void {
    if (this.sessions.get(id)?.owner.userId === userId) this.drop(id);
  }

  private drop(id: string): void {
    const session = this.sessions.get(id);
    if (!session) return;
    clearTimeout(session.timer);
    session.controller.abort();
    this.sessions.delete(id);
  }

  private async livePlaylist(session: Session, live: LiveHls) {
    return {
      status: 200,
      headers: { 'content-type': 'application/vnd.apple.mpegurl' },
      body: rewritePlaylist(String(await live.read('index.m3u8')), (file) =>
        this.add(session, { local: live, file, kind: 'part' }),
      ),
    };
  }

  private add(session: Session, asset: Asset): string {
    const key = 'local' in asset ? 'local:' + asset.file : asset.kind + ':' + asset.url.href;
    const previous = session.references.get(key);
    if (previous) return previous;
    const bytes = Buffer.byteLength(key);
    if (session.assets.size >= ASSET_LIMIT || session.bytes + bytes > 2 * PLAYLIST_LIMIT) throw upstreamError();
    const id = token();
    session.assets.set(id, asset);
    session.references.set(key, id);
    session.bytes += bytes;
    return id;
  }
}

function header(value: string | string[] | undefined): string {
  return typeof value === 'string' ? value : '';
}

export function rewritePlaylist(playlist: string, resolve: (uri: string, playlist: boolean) => string): string {
  const normalized = playlist.replace(/^\uFEFF/, '').trimStart();
  if (!/^#EXTM3U(?:\r?\n|$)/.test(normalized) || /\{\$/.test(normalized)) throw upstreamError();
  let variant = false;
  return normalized
    .split(/\r?\n/)
    .map((line) => {
      if (!line.trim()) return line;
      if (line.startsWith('#')) {
        if (line.startsWith('#EXT-X-STREAM-INF:')) variant = true;
        const includesPlaylist = /^#EXT-X-(?:MEDIA|I-FRAME-STREAM-INF|IMAGE-STREAM-INF|RENDITION-REPORT):/.test(line);
        return line.replace(
          /([,:](?:[A-Z0-9-]+-)?URI=)"([^"]+)"/g,
          (_, attribute: string, url: string) => `${attribute}"${resolve(url, includesPlaylist)}"`,
        );
      }
      const path = resolve(line.trim(), variant || /\.m3u8(?:[?#]|$)/i.test(line));
      variant = false;
      return path;
    })
    .join('\n');
}

function relayHeaders(raw: Record<string, string> = {}): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (!['user-agent', 'referer', 'origin'].includes(key.toLowerCase())) continue;
    if (typeof value !== 'string' || value.length > 2048 || /[\r\n\0]/.test(value))
      throw badRequest('无效的来源请求头');
    if (key.toLowerCase() !== 'user-agent') publicUrl(value);
    result[key] = value;
  }
  return result;
}
