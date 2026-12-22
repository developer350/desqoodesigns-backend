import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { SignedStorageTokenPayload, StorageService } from '../services/storage.service.js';
import type { Env } from '../utils/env.js';
import { AppError, unauthorizedError } from '../utils/errors.js';

const tokenQuerySchema = z.object({
  token: z.string().min(1, 'Missing signed storage token'),
});

export function registerStorageRoutes(
  app: FastifyInstance,
  storageService: StorageService,
  env: Pick<Env, 'MAX_CAD_FILE_BYTES'>,
): void {
  const verifiedUploadPayloads = new WeakMap<FastifyRequest, SignedStorageTokenPayload>();

  app.register(async (scoped) => {
    const parseRawBuffer = (
      _req: unknown,
      body: Buffer,
      done: (err: Error | null, body?: Buffer) => void,
    ) => {
      done(null, body);
    };

    scoped.addContentTypeParser(
      ['application/step', 'application/octet-stream', 'text/plain'],
      { parseAs: 'buffer', bodyLimit: env.MAX_CAD_FILE_BYTES },
      parseRawBuffer,
    );

    scoped.put(
      '/api/v1/storage/upload',
      {
        onRequest: async (request) => {
          const parsed = tokenQuerySchema.safeParse(request.query);
          if (!parsed.success) {
            throw unauthorizedError('Missing or invalid signed storage token');
          }
          const payload = storageService.verifySignedToken(parsed.data.token, 'upload');
          verifiedUploadPayloads.set(request, payload);
        },
      },
      async (request, reply) => {
        const payload = verifiedUploadPayloads.get(request);
        if (!payload) {
          throw unauthorizedError('Missing signed storage token');
        }

        if (!Buffer.isBuffer(request.body)) {
          throw new AppError(
            'VALIDATION_ERROR',
            400,
            'Expected raw STEP file payload (application/step, application/octet-stream, or text/plain)',
          );
        }

        await storageService.writeUploadedFile(payload.storagePath, request.body);

        return reply.status(200).send({
          ok: true,
          path: payload.storagePath,
          sizeBytes: request.body.byteLength,
        });
      },
    );
  });

  app.get('/api/v1/storage/download', async (request, reply) => {
    const { token } = tokenQuerySchema.parse(request.query);
    const payload = storageService.verifySignedToken(token, 'download');

    const { stream, sizeBytes, filename } = await storageService.openDownloadStream(
      payload.storagePath,
      payload.filename,
    );

    reply.header('Content-Type', 'application/step');
    reply.header('Content-Length', String(sizeBytes));
    reply.header('Content-Disposition', `attachment; filename="${filename}"`);
    reply.header('Cache-Control', 'private, no-store');

    return reply.send(stream);
  });
}
