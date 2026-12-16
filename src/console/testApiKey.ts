import Anthropic from '@anthropic-ai/sdk';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Clock } from '../clock.js';
import { decryptSecret } from '../crypto/gcm.js';
import type { Pool } from '../db/pools.js';
import { realSuperAdminOnly } from './routes.js';

/**
 * "Test key" for the console's AI settings: checks that the saved Anthropic API key works with a model.
 *
 * Kept out of the console routes module on purpose: the console itself never decrypts the key. This module
 * decrypts it only to make the check, server side, and answers with a result and a fixed message, never the
 * key or Anthropic's raw error text. It reads the key with the app_control pool (console_role cannot).
 */

export type TestResult =
  | { ok: true; model: string }
  | { ok: false; reason: TestFailure; message: string };

export type TestFailure =
  | 'no_key'
  | 'invalid_key'
  | 'permission_denied'
  | 'unknown_model'
  | 'no_credit'
  | 'bad_request'
  | 'rate_limited'
  | 'anthropic_unavailable'
  | 'network_error'
  | 'unexpected';

const MESSAGES: Record<TestFailure, string> = {
  no_key: 'No API key is saved yet.',
  invalid_key: 'Anthropic rejected the key. Check that it was copied in full and has not been revoked.',
  permission_denied: 'The key is valid but is not allowed to use this model or resource.',
  unknown_model: 'The key works, but Anthropic does not recognise this model name.',
  no_credit: 'The key works, but the Anthropic account has no credit left. Add credit in the Anthropic Console.',
  bad_request: 'Anthropic refused the test request. Check the model name.',
  rate_limited: 'The key works, but Anthropic is rate limiting it right now. Try again in a minute.',
  anthropic_unavailable: 'Anthropic is unavailable or overloaded right now. Try again shortly.',
  network_error: 'Could not reach Anthropic from the server. Check the server’s outbound internet access.',
  unexpected: 'The test failed for an unexpected reason. See the server log.',
};

const fail = (reason: TestFailure): TestResult => ({ ok: false, reason, message: MESSAGES[reason] });

/** Maps an SDK error to a result. Never copies Anthropic's message text into the answer. */
export function classifyError(e: unknown): TestResult {
  if (e instanceof Anthropic.AuthenticationError) return fail('invalid_key');
  if (e instanceof Anthropic.PermissionDeniedError) return fail('permission_denied');
  if (e instanceof Anthropic.NotFoundError) return fail('unknown_model');
  if (e instanceof Anthropic.RateLimitError) return fail('rate_limited');
  if (e instanceof Anthropic.BadRequestError) {
    // A spent account answers 400 invalid_request_error; only its message tells it apart.
    return /credit balance/i.test(e.message) ? fail('no_credit') : fail('bad_request');
  }
  if (e instanceof Anthropic.InternalServerError) return fail('anthropic_unavailable');
  if (e instanceof Anthropic.APIConnectionError) return fail('network_error');
  if (e instanceof Anthropic.APIError && typeof e.status === 'number' && e.status >= 500) return fail('anthropic_unavailable');
  return fail('unexpected');
}

/** The two calls the check makes; injectable so tests never reach Anthropic. */
export interface KeyChecker {
  check(apiKey: string, model: string): Promise<void>;
}

export const anthropicChecker: KeyChecker = {
  async check(apiKey, model) {
    const client = new Anthropic({ apiKey, maxRetries: 0, timeout: 20_000 });
    // Free: proves the key and that the model exists for it.
    await client.models.retrieve(model);
    // Smallest billed call: proves the account can actually run requests (credit, permissions).
    await client.messages.create({ model, max_tokens: 16, messages: [{ role: 'user', content: 'Reply with OK.' }] });
  },
};

const body = z
  .object({ model: z.string().min(1).max(100).regex(/^[a-z0-9.-]+$/).optional() })
  .strict()
  .default({});

const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 10;

export async function testApiKeyRoutes(
  app: FastifyInstance,
  opts: { control: Pool; clock: Clock; settingsEncKey: string; checker?: KeyChecker },
): Promise<void> {
  const { control, clock, settingsEncKey } = opts;
  const checker = opts.checker ?? anthropicChecker;
  const recent = new Map<string, number[]>();
  app.addHook('preHandler', realSuperAdminOnly);

  const limited = (req: FastifyRequest) => {
    const now = clock.now().getTime();
    const id = req.session!.userId;
    const hits = (recent.get(id) ?? []).filter((t) => now - t < WINDOW_MS);
    if (hits.length >= MAX_PER_WINDOW) return true;
    hits.push(now);
    recent.set(id, hits);
    return false;
  };

  app.post('/console/ai-settings/test-key', async (req, reply) => {
    const p = body.safeParse(req.body ?? {});
    if (!p.success) return reply.code(400).send({ error: 'invalid_request' });
    if (limited(req)) return reply.code(429).send({ error: 'too_many_requests' });

    const r = await control.query<{ api_key_enc: string | null; default_model: string }>(
      'select api_key_enc, default_model from ai_settings',
    );
    const row = r.rows[0]!;
    const model = p.data.model ?? row.default_model;
    let result: TestResult;
    if (!row.api_key_enc) result = fail('no_key');
    else {
      try {
        await checker.check(decryptSecret(row.api_key_enc, settingsEncKey), model);
        result = { ok: true, model };
      } catch (e) {
        result = classifyError(e);
        if (result.ok === false && result.reason === 'unexpected') {
          req.log.warn({ errorName: (e as Error)?.name }, 'api key test failed unexpectedly');
        }
      }
    }
    await control.query(
      `insert into audit_events (company_id, actor_user_id, action, detail, created_at) values (null, $1, 'ai_api_key_tested', $2, $3)`,
      [req.session!.userId, JSON.stringify({ model, ok: result.ok, reason: result.ok ? null : result.reason }), clock.now()],
    );
    return result;
  });
}
