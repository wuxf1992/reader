import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { MediaBackgroundGrants } from '../../media/background-grants.ts';
import type { MediaPlayback } from '../../media/playback.ts';

export function registerMediaBackgroundRoutes(
  app: FastifyInstance,
  background: MediaBackgroundGrants,
  playback: MediaPlayback,
  backgroundToken: (request: FastifyRequest) => string,
): void {
  app.get<{ Querystring: { offset?: string; part?: string } }>(
    '/api/v1/media/background/playlist',
    { logLevel: 'silent' },
    async (request, reply) =>
      reply
        .header('cache-control', 'private, no-store')
        .send(
          background.playlist(backgroundToken(request), Number(request.query.offset ?? 0), request.query.part ?? ''),
        ),
  );
  app.post<{ Params: { id: string }; Body: { ticket: string } }>(
    '/api/v1/media/background/playback/:id/source',
    {
      logLevel: 'silent',
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['ticket'],
          properties: { ticket: { type: 'string', minLength: 40, maxLength: 100 } },
        },
      },
    },
    async (request, reply) => {
      background.authorizeSession(backgroundToken(request), request.params.id);
      const url = await playback.directUrl(request.params.id, request.body.ticket);
      background.authorizeSession(backgroundToken(request), request.params.id);
      return reply.header('cache-control', 'private, no-store').send({
        url: url ?? `/api/v1/media/streams/${request.params.id}?ticket=${encodeURIComponent(request.body.ticket)}`,
        local: !url,
      });
    },
  );
}
