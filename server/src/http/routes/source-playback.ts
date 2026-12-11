import type { FastifyInstance, preHandlerHookHandler } from 'fastify';
import { AppError } from '../../lib/errors.ts';
import { extensionValues } from '../../sources/extensions.ts';
import { SourcePlayback, playbackPage } from '../../sources/source-playback.ts';
import type { SourceHost } from '../../services/source-host.ts';
import { isolateBookResource } from '../assets.ts';
import { withSignal } from '../request-signal.ts';

export interface SourcePlaybackRouteDeps {
  auth: preHandlerHookHandler;
  host: SourceHost;
  playback: SourcePlayback;
  mayPlay: (owner: { userId: string; sourceId: string; authVersion: number }) => boolean;
  textBody: (body: unknown, name: string) => string;
}

export function registerSourcePlaybackRoutes(app: FastifyInstance, deps: SourcePlaybackRouteDeps): void {
  const { auth, host, playback, mayPlay, textBody } = deps;
  app.get('/api/v1/sources/playback/:ticket/:asset', { onRequest: isolateBookResource }, async (request, reply) => {
    const { ticket, asset } = request.params as { ticket: string; asset: string };
    const url = playback.redirect(ticket, asset, mayPlay);
    return reply
      .code(307)
      .header('location', url)
      .header('cache-control', 'private, no-store')
      .header('referrer-policy', 'no-referrer')
      .send();
  });
  app.get(
    '/api/v1/sources/playback/:ticket/:asset/info',
    { onRequest: isolateBookResource, logLevel: 'silent' },
    async (request, reply) => {
      const { ticket, asset } = request.params as { ticket: string; asset: string };
      reply.header('cache-control', 'private, no-store');
      return withSignal(request, reply, (signal) =>
        playback.info(ticket, asset, mayPlay, AbortSignal.any([signal, AbortSignal.timeout(8000)])),
      );
    },
  );
  const directOnly = () => {
    throw new AppError(410, 'SOURCE_PLAYBACK_DIRECT_ONLY', 'Reader 不再转发视频，请使用设备直连播放或本机播放器。');
  };
  app.get(
    '/api/v1/sources/playback/:ticket/:asset/workspace',
    { logLevel: 'silent', onRequest: isolateBookResource },
    async (request, reply) => {
      const { ticket, asset } = request.params as { ticket: string; asset: string };
      return reply.header('cache-control', 'private, no-store').send(playback.workspace(ticket, asset, mayPlay));
    },
  );
  app.post(
    '/api/v1/sources/playback/:ticket/:asset/workspace',
    { logLevel: 'silent', onRequest: isolateBookResource, bodyLimit: 32_768 },
    async (request, reply) => {
      const { ticket, asset } = request.params as { ticket: string; asset: string };
      const body = request.body as Record<string, unknown>;
      const action = textBody(body, 'action');
      const values = extensionValues(body.values ?? {});
      if (body.prefetch === true && action === 'live') {
        const { owner, context } = playback.prefetchAction(ticket, asset, mayPlay, action);
        const page = await withSignal(request, reply, (signal) =>
          host.tvPage(owner.userId, owner.sourceId, context.pageId, action, values, signal),
        );
        reply.header('cache-control', 'private, no-store');
        return { page: playbackPage(page, true) };
      }
      const { owner, context, generation } = playback.action(ticket, asset, mayPlay, action, values);
      const page = await withSignal(request, reply, (signal) =>
        context.tv
          ? host.tvPage(owner.userId, owner.sourceId, context.pageId, action, values, signal)
          : host.plugins.sourcePage(owner.sourceId, context.pageId, owner.userId, action, values),
      );
      reply.header('cache-control', 'private, no-store');
      return playback.update(ticket, asset, mayPlay, page, action, values, generation);
    },
  );
  app.post('/api/v1/sources/playback/:ticket/:asset/relay', { preHandler: auth }, directOnly);
  app.get('/api/v1/sources/relay/:ticket/:asset', { onRequest: isolateBookResource, logLevel: 'silent' }, directOnly);
  app.delete('/api/v1/sources/relay/:ticket', { preHandler: auth }, async () => ({ ok: true }));
}
