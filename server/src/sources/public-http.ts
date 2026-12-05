import { lookup } from 'node:dns/promises';
import { request as http, Agent as HttpAgent, type IncomingMessage } from 'node:http';
import { request as https, Agent as HttpsAgent } from 'node:https';
import { isIP } from 'node:net';
import ipaddr from 'ipaddr.js';
import { createUnzip } from 'node:zlib';
import { AppError, badRequest } from '../lib/errors.ts';

const httpAgent = new HttpAgent({ keepAlive: true, maxSockets: 16, maxFreeSockets: 4, timeout: 20000 });
const httpsAgent = new HttpsAgent({ keepAlive: true, maxSockets: 16, maxFreeSockets: 4, timeout: 20000 });

export function publicHttpUrl(value: string, base?: URL): URL {
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    throw badRequest('无效的来源地址', 'SOURCE_PLAYBACK_URL');
  }
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    (isIP(url.hostname.replace(/^\[|\]$/g, ''))
      ? ipaddr.process(url.hostname.replace(/^\[|\]$/g, '')).range() !== 'unicast'
      : !url.hostname.includes('.')) ||
    url.href.length > 8192
  )
    throw badRequest('来源地址必须是公开的 HTTP(S) 域名', 'SOURCE_PLAYBACK_URL');
  url.hash = '';
  return url;
}

export const upstreamError = () => new AppError(502, 'SOURCE_PLAYBACK_UPSTREAM', '来源暂时无法访问，请换源或稍后重试');

/** Pin the checked public DNS answer for every connection, including redirects. */
export async function openPublicHttp(
  url: URL,
  headers: Record<string, string>,
  signal: AbortSignal,
  allowedOrigin?: string,
  payload?: { method: 'POST'; body: Buffer } | { method: 'HEAD' },
): Promise<{ response: IncomingMessage; url: URL }> {
  try {
    for (let redirects = 0; redirects < 5; redirects++) {
      signal.throwIfAborted();
      url = publicHttpUrl(url.href);
      if (allowedOrigin && url.origin !== allowedOrigin) throw upstreamError();
      const hostname = url.hostname.replace(/^\[|\]$/g, '');
      const family = isIP(hostname);
      const addresses = family ? [{ address: hostname, family }] : await lookup(hostname, { all: true });
      if (!addresses.length || addresses.some(({ address }) => ipaddr.process(address).range() !== 'unicast'))
        throw upstreamError();
      const response = await new Promise<IncomingMessage>((resolve, reject) => {
        const get = url.protocol === 'https:' ? https : http;
        const request = get(
          url,
          {
            signal,
            method: payload?.method ?? 'GET',
            headers: {
              'accept-encoding': 'identity',
              ...headers,
              ...(payload && 'body' in payload ? { 'content-length': String(payload.body.length) } : {}),
            },
            agent: url.protocol === 'https:' ? httpsAgent : httpAgent,
            lookup: (_host, options, callback) => {
              if (options.all) callback(null, addresses);
              else callback(null, addresses[0]!.address, addresses[0]!.family);
            },
          },
          resolve,
        );
        request.setTimeout(20_000, () => request.destroy(upstreamError()));
        request.once('error', reject);
        request.end(payload && 'body' in payload ? payload.body : undefined);
      });
      if (![301, 302, 303, 307, 308].includes(response.statusCode ?? 0)) return { response, url };
      const location = response.headers.location;
      response.destroy();
      if (!location) break;
      const next = publicHttpUrl(location, url);
      if (payload?.method === 'POST' && next.origin !== url.origin) throw upstreamError();
      url = next;
    }
    throw upstreamError();
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof AppError ? error : upstreamError();
  }
}

export async function readPublicBytes(response: IncomingMessage, limit = 2 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  const encoding = String(response.headers['content-encoding'] ?? '').toLowerCase();
  const stream = ['gzip', 'deflate'].includes(encoding) ? response.pipe(createUnzip()) : response;
  const failed = (error: Error) => stream.destroy(error);
  if (stream !== response) response.on('error', failed);
  try {
    for await (const chunk of stream) {
      const bytes = Buffer.from(chunk);
      size += bytes.length;
      if (size > limit) throw upstreamError();
      chunks.push(bytes);
    }
    return Buffer.concat(chunks);
  } finally {
    response.removeListener('error', failed);
    stream.destroy();
    response.destroy();
  }
}

export async function readPublicText(response: IncomingMessage, limit = 2 * 1024 * 1024): Promise<string> {
  return (await readPublicBytes(response, limit)).toString('utf8').replace(/^\uFEFF/, '');
}
