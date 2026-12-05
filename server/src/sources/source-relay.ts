import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { AppError, badRequest, notFound } from '../lib/errors.ts';

import type { PlaybackRequest } from './source-playback.ts';
import { playbackKind } from './source-playback.ts';
import { openPublicHttp, publicHttpUrl as publicUrl, upstreamError, readPublicText } from './public-http.ts';
interface Asset {
  url: URL;
  kind: 'hls' | 'file' | 'audio' | 'part';
  mime?: string;
}
interface Session {
  owner: { userId: string; sourceId: string; authVersion: number };
  expires: number;
  assets: Map<string, Asset>;
  references: Map<string, string>;
  bytes: number;
  headers: Record<string, string>;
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
    };
    const asset = this.add(session, { url, kind, mime: playbackMime(url, kind) });
    for (const [old, entry] of this.sessions) if (entry.expires <= Date.now()) this.sessions.delete(old);
    if (this.sessions.size >= SESSION_LIMIT) this.sessions.delete(this.sessions.keys().next().value!);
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
    if (!session || !target || session.expires <= Date.now() || !mayPlay(session.owner))
      throw notFound('播放链接已失效，请重新选集', 'SOURCE_PLAYBACK_EXPIRED');
    if (range && !/^bytes=(?:\d{1,16}-\d{0,16}|-\d{1,16})$/.test(range))
      throw new AppError(416, 'SOURCE_PLAYBACK_RANGE', '视频不支持该分段范围');
    const { response, url } = await this.open(
      target.url,
      { ...session.headers, ...(range && target.kind !== 'hls' ? { Range: range } : {}) },
      signal,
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
    if (
      target.kind === 'hls' ||
      ['application/vnd.apple.mpegurl', 'application/x-mpegurl', 'audio/mpegurl'].includes(type)
    ) {
      const playlist = await readPublicText(response, PLAYLIST_LIMIT);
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
    if (
      /(?:^text\/|html|xml|javascript|image\/|json)/i.test(type) ||
      (status === 206 && !/^bytes \d+-\d+\/(?:\d+|\*)$/.test(header(headers['content-range'])))
    ) {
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
    if (this.sessions.get(id)?.owner.userId === userId) this.sessions.delete(id);
  }

  private add(session: Session, asset: Asset): string {
    const key = asset.kind + ':' + asset.url.href;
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
  if (!/^#EXTM3U(?:\r?\n|$)/.test(playlist) || /\{\$/.test(playlist)) throw upstreamError();
  let variant = false;
  return playlist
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
