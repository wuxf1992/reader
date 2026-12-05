import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { badRequest, notFound } from '../lib/errors.ts';
import { publicHttpUrl, openPublicHttp } from './public-http.ts';

export interface PlaybackRequest {
  title: string;
  url: string;
  headers?: Record<string, string>;
  /** Live lists may use extensionless HLS endpoints, public IPs and custom ports. */
  kind?: 'hls' | 'file';
}

interface Session {
  owner: { userId: string; sourceId: string; authVersion: number };
  expires: number;
  asset: string;
  url: string;
  request: PlaybackRequest;
}

const SESSION_LIMIT = 64;
const invalidMedia = () => badRequest('来源未提供可直接播放的音视频或 HLS 地址', 'SOURCE_PLAYBACK_URL');
const token = () => randomBytes(18).toString('base64url');

function publicUrl(value: string): URL {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalidMedia();
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.port ||
    isIP(url.hostname.replace(/^\[|\]$/g, '')) ||
    !url.hostname.includes('.') ||
    url.href.length > 8192
  )
    throw invalidMedia();
  url.hash = '';
  return url;
}

export function playbackKind(url: URL): 'hls' | 'file' | 'audio' {
  if (/\.m3u8$/i.test(url.pathname)) return 'hls';
  if (/\.mp4$/i.test(url.pathname)) return 'file';
  if (/\.(?:mp3|m4a|aac|ogg|oga|wav|flac)$/i.test(url.pathname)) return 'audio';
  throw invalidMedia();
}

export class SourcePlayback {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly open = openPublicHttp) {}

  create(owner: Session['owner'], request: PlaybackRequest) {
    const url = request.kind ? publicHttpUrl(request.url) : publicUrl(request.url);
    const kind = request.kind ?? playbackKind(url);
    const id = token();
    const asset = token();
    for (const [old, entry] of this.sessions) if (entry.expires <= Date.now()) this.sessions.delete(old);
    if (this.sessions.size >= SESSION_LIMIT) this.sessions.delete(this.sessions.keys().next().value!);
    this.sessions.set(id, {
      owner,
      expires: Date.now() + 4 * 3600_000,
      asset,
      url: url.href,
      request: { ...request, url: url.href },
    });
    return { title: request.title, kind, url: url.href, path: `/api/v1/sources/playback/${id}/${asset}` };
  }

  // Cached clients still use tickets; redirect them without fetching any media on the server.
  redirect(id: string, asset: string, mayPlay: (owner: Session['owner']) => boolean): string {
    const session = this.sessions.get(id);
    if (!session || session.asset !== asset || session.expires <= Date.now() || !mayPlay(session.owner))
      throw notFound('播放链接已失效，请重新选集', 'SOURCE_PLAYBACK_EXPIRED');
    return session.url;
  }

  async info(id: string, asset: string, mayPlay: (owner: Session['owner']) => boolean, signal: AbortSignal) {
    const original = this.redirect(id, asset, mayPlay);
    const session = this.sessions.get(id)!;
    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(session.request.headers ?? {})) {
      if (!['user-agent', 'referer', 'origin'].includes(key.toLowerCase())) continue;
      if (value.length > 2048 || /[\r\n\0]/.test(value)) throw badRequest('无效的来源请求头');
      if (key.toLowerCase() !== 'user-agent') publicHttpUrl(value);
      headers[key] = value;
    }
    // HEAD follows source redirects, but never reads or forwards a media body.
    const { response, url } = await this.open(publicHttpUrl(original), headers, signal, undefined, { method: 'HEAD' });
    response.destroy();
    return { url: response.statusCode === 200 || response.statusCode === 206 ? url.href : original };
  }
}
