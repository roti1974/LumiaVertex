import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';

export const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";

const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url));

/**
 * Serves public/ (GET / is index.html) and adds the security headers to every response,
 * including 404s and API JSON. Call on the root instance, not inside an encapsulated plugin,
 * so the hook covers every route registered after it.
 */
export function registerStatic(app: FastifyInstance): void {
  app.addHook('onSend', async (_req, reply) => {
    reply.header('content-security-policy', CSP);
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
  });
  app.register(fastifyStatic, { root: PUBLIC_DIR });
  // Invitation emails link to /invite/<token>; the page shell reads the token and moves it into the hash route.
  app.get('/invite/:token', (_req, reply) => reply.sendFile('index.html'));
}
