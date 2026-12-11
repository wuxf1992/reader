import { Worker } from 'node:worker_threads';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SourceContext } from '../sources/types.ts';
import { AppError, badRequest } from '../lib/errors.ts';
import { openPublicHttp, publicHttpUrl, readPublicBytes } from '../sources/public-http.ts';
import type { TvRule, TvObject } from './config.ts';
import { record } from './config.ts';

export function decodeTvText(bytes: Uint8Array, contentType: string, fallbackEncoding?: unknown): string {
  const raw =
    /charset=([^;\s]+)/i.exec(contentType)?.[1] ||
    (typeof fallbackEncoding === 'string' ? fallbackEncoding : '') ||
    'utf-8';
  const charset = raw.trim().replace(/^["']|["']$/g, '') || 'utf-8';
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

let activeWorkers = 0;
export async function runTvRule(ctx: SourceContext, rule: TvRule, method: string, args: unknown[]): Promise<TvObject> {
  if (rule.type !== 'drpy' || !rule.manifest) throw badRequest(rule.reason || '此来源未适配');
  if (activeWorkers >= 5) throw new AppError(429, 'TV_BUSY', 'TV 正在解析其他来源，请稍后重试');
  activeWorkers++;
  let worker: Worker | undefined, state: string | undefined;
  const pending = new Map<number, AbortController>();
  try {
    state = await mkdtemp(join(tmpdir(), 'reader-tv-rule-'));
    const storageKey = 'drpy:' + rule.id,
      stored = await ctx.storage?.get(storageKey);
    if (stored && typeof stored === 'object')
      await writeFile(join(state, 'local.json'), JSON.stringify(stored), { mode: 0o600 });
    worker = new Worker(new URL('./vendor/drpy-worker.cjs', import.meta.url), {
      workerData: { manifest: rule.manifest, state },
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: 96, stackSizeMb: 2 },
      stdout: true,
      stderr: true,
    });
    worker.stdout?.resume();
    worker.stderr?.resume();
    const port = await new Promise<number>((resolve, reject) => {
      const timer = setTimeout(() => reject(badRequest('规则启动超时', 'TV_RULE_TIMEOUT')), 8000);
      worker!.once('error', reject);
      worker!.on('message', (message) => {
        if (message.kind === 'ready') {
          clearTimeout(timer);
          resolve(message.port);
        } else if (message.kind === 'fatal') {
          clearTimeout(timer);
          reject(badRequest('规则无法启动', 'TV_RULE_FAILED'));
        } else if (message.kind === 'cancel') {
          const id = Number(message.id);
          const controller = pending.get(id);
          if (controller) {
            pending.delete(id);
            controller.abort();
          }
        } else if (message.kind === 'http') {
          const id = Number(message.id);
          const controller = new AbortController();
          pending.set(id, controller);
          const signal = AbortSignal.any([ctx.signal, controller.signal, AbortSignal.timeout(8000)]);
          const answer = (ok: boolean, value: unknown) => {
            const control = new Int32Array(message.buffer, 0, 4);
            let status = ok ? 1 : 2;
            let bytes = Buffer.from(JSON.stringify(value));
            if (bytes.length > message.buffer.byteLength - 16) {
              status = 2;
              bytes = Buffer.from(JSON.stringify({ error: 'drpy_http_response' }));
              if (bytes.length > message.buffer.byteLength - 16) return;
            }
            Buffer.from(message.buffer, 16, bytes.length).set(bytes);
            Atomics.store(control, 1, bytes.length);
            Atomics.store(control, 0, status);
            Atomics.notify(control, 0);
          };
          void (async () => {
            try {
              const url = publicHttpUrl(String(message.url), new URL(rule.origin));
              if (/\.(?:m3u8|mp4|ts|m4s|flv|mp3|m4a|aac)(?:$)/i.test(url.pathname)) throw Error('media body');
              const method = String(message.options?.method || 'GET').toUpperCase();
              if (!['GET', 'POST'].includes(method)) throw Error('unsupported request method');
              const headers: Record<string, string> = {
                'User-Agent': 'okhttp/4.12.0',
                'accept-encoding': 'gzip, deflate',
              };
              for (const [key, value] of Object.entries(record(message.options?.headers))) {
                if (
                  typeof value === 'string' &&
                  value.length <= 2048 &&
                  !/[\r\n\0]/.test(value) &&
                  !['host', 'connection', 'content-length', 'authorization', 'cookie', 'accept-encoding'].includes(
                    key.toLowerCase(),
                  )
                )
                  headers[key] = value;
              }
              const raw = message.options?.body ?? message.options?.data ?? '';
              const body = Buffer.from(typeof raw === 'string' ? raw : JSON.stringify(raw));
              if (body.length > 512 * 1024) throw Error('request too large');
              const { response, url: finalUrl } = await openPublicHttp(
                url,
                headers,
                signal,
                undefined,
                method === 'POST' ? { method: 'POST', body } : undefined,
              );
              const type = String(response.headers['content-type'] || '');
              if (response.statusCode! >= 400 || /^(?:video|audio)\//i.test(type) || /mpegurl/i.test(type)) {
                response.destroy();
                throw Error('source unavailable');
              }
              const bytes = await readPublicBytes(response, 2 * 1024 * 1024);
              const resultHeaders = Object.fromEntries(
                Object.entries(response.headers).filter(([, value]) => typeof value === 'string'),
              );
              answer(true, {
                code: response.statusCode,
                content:
                  message.options?.buffer === 2
                    ? bytes.toString('base64')
                    : decodeTvText(bytes, type, message.sourceEncoding),
                headers: resultHeaders,
                url: finalUrl.href,
              });
            } catch {
              answer(false, { error: 'drpy_source_unavailable' });
            } finally {
              if (pending.get(id) === controller) pending.delete(id);
            }
          })();
        }
      });
      const abort = () => {
        clearTimeout(timer);
        reject(ctx.signal.reason);
      };
      ctx.signal.addEventListener('abort', abort, { once: true });
      worker!.once('exit', () => {
        clearTimeout(timer);
        ctx.signal.removeEventListener('abort', abort);
        reject(badRequest('规则进程已退出', 'TV_RULE_FAILED'));
      });
    });
    const response = await fetch('http://127.0.0.1:' + port + '/api/drpy', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ version: 1, method, args }),
      signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(24000)]),
    });
    const result = record(await response.json());
    if (!response.ok) {
      const code = String(result.error || '');
      throw badRequest(
        code.includes('verification')
          ? '源站要求验证，请换源'
          : code.includes('media')
            ? '来源需要专用嗅探或不支持的播放协议'
            : '来源访问失败或规则已失效，请换源',
        'TV_RULE_FAILED',
      );
    }
    try {
      const value = JSON.parse(await readFile(join(state, 'local.json'), 'utf8'));
      await ctx.storage?.set(storageKey, value);
    } catch {}
    return result;
  } finally {
    for (const controller of pending.values()) controller.abort();
    await worker?.terminate();
    if (state) await rm(state, { recursive: true, force: true });
    activeWorkers--;
  }
}
