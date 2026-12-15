import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Clock } from '../clock.js';
import type { Pool } from '../db/pools.js';

export type CodePurpose = 'login' | 'reset';

const CODE_TTL_MS = 10 * 60 * 1000;
const SEND_WINDOW_MS = 15 * 60 * 1000;
const MAX_SENDS = 3;
const MAX_ATTEMPTS = 5;

function hashCode(salt: string, code: string): Buffer {
  return createHash('sha256').update(salt).update(code).digest();
}

/**
 * Issues a 6 digit code, invalidating earlier unused codes of the same purpose.
 * Sends are limited per user and purpose within a sliding window.
 */
export async function issueEmailCode(
  db: Pool,
  clock: Clock,
  userId: string,
  purpose: CodePurpose,
): Promise<{ code: string } | { error: 'too_many_sends' }> {
  const now = clock.now();
  const code = randomInt(0, 1_000_000).toString().padStart(6, '0');
  const salt = randomBytes(16).toString('hex');
  const client = await db.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`email_code:${userId}`]);
    const recent = await client.query(
      'select count(*)::int as n from email_codes where user_id = $1 and purpose = $3 and created_at > $2',
      [userId, new Date(now.getTime() - SEND_WINDOW_MS), purpose],
    );
    if (recent.rows[0].n >= MAX_SENDS) {
      await client.query('rollback');
      return { error: 'too_many_sends' };
    }
    await client.query(
      'update email_codes set used_at = $3 where user_id = $1 and purpose = $2 and used_at is null',
      [userId, purpose, now],
    );
    await client.query(
      `insert into email_codes (user_id, code_hash, salt, purpose, expires_at, created_at)
       values ($1, $2, $3, $4, $5, $6)`,
      [userId, hashCode(salt, code).toString('hex'), salt, purpose, new Date(now.getTime() + CODE_TTL_MS), now],
    );
    await client.query('commit');
    return { code };
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Checks a code against the latest unused code for the user and purpose.
 * Submissions for one user and purpose are serialised, and success is claimed with
 * a conditional UPDATE, so a code can succeed at most once.
 */
export async function verifyEmailCode(
  db: Pool,
  clock: Clock,
  userId: string,
  purpose: CodePurpose,
  code: string,
): Promise<'ok' | 'invalid' | 'expired' | 'locked'> {
  const now = clock.now();
  const client = await db.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`email_code:${userId}`]);
    const latest = await client.query(
      `select id, code_hash, salt, attempts, expires_at from email_codes
       where user_id = $1 and purpose = $2 and used_at is null
       order by created_at desc limit 1`,
      [userId, purpose],
    );
    const row = latest.rows[0];
    let result: 'ok' | 'invalid' | 'expired' | 'locked';
    if (!row) {
      result = 'invalid';
    } else if (row.attempts >= MAX_ATTEMPTS) {
      result = 'locked';
    } else if (new Date(row.expires_at).getTime() <= now.getTime()) {
      result = 'expired';
    } else {
      const expected = Buffer.from(row.code_hash, 'hex');
      const actual = hashCode(row.salt, String(code));
      const match = expected.length === actual.length && timingSafeEqual(expected, actual);
      if (match) {
        const claimed = await client.query(
          'update email_codes set used_at = $2 where id = $1 and used_at is null returning id',
          [row.id, now],
        );
        result = claimed.rowCount ? 'ok' : 'invalid';
      } else {
        await client.query('update email_codes set attempts = attempts + 1 where id = $1', [row.id]);
        result = 'invalid';
      }
    }
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}
