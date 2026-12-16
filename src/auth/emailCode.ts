import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import type { Clock } from '../clock.js';
import type { PoolClient } from 'pg';
import type { Pool } from '../db/pools.js';

export type CodePurpose = 'login' | 'reset' | 'totp_enroll';

const CODE_TTL_MS = 10 * 60 * 1000;
const SEND_WINDOW_MS = 15 * 60 * 1000;
const MAX_SENDS = 3;
const MAX_ATTEMPTS = 5;

/** Per account and purpose, rolling 24 h: at most this many codes sent... */
export const DAILY_SEND_CAP = 10;
/** ...and this many wrong codes checked. Reaching either locks that flow until the window passes. */
export const DAILY_FAILURE_CAP = 20;
export const DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;

type Q = Pick<PoolClient, 'query'>;

/** Called (at most once per account and purpose per 24 h) when a daily cap locks the flow. */
export type LockNotice = () => void;

async function dailyUsage(c: Q, userId: string, purpose: CodePurpose, now: Date) {
  const r = await c.query<{ sends: number; failures: number }>(
    `select count(*)::int as sends, coalesce(sum(attempts), 0)::int as failures from email_codes
     where user_id = $1 and purpose = $2 and created_at > $3`,
    [userId, purpose, new Date(now.getTime() - DAILY_WINDOW_MS)],
  );
  return r.rows[0]!;
}

/** True when this call claimed the (once per 24 h) notice for the account and purpose. */
async function claimNotice(c: Q, userId: string, purpose: CodePurpose, now: Date): Promise<boolean> {
  const r = await c.query(
    `insert into email_flow_notices (user_id, purpose, notified_at) values ($1, $2, $3)
     on conflict (user_id, purpose) do update set notified_at = excluded.notified_at
       where email_flow_notices.notified_at <= $4
     returning user_id`,
    [userId, purpose, now, new Date(now.getTime() - DAILY_WINDOW_MS)],
  );
  return !!r.rowCount;
}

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
  onLocked?: LockNotice,
): Promise<{ code: string } | { error: 'too_many_sends' | 'flow_locked' }> {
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
    const daily = await dailyUsage(client, userId, purpose, now);
    if (daily.sends >= DAILY_SEND_CAP || daily.failures >= DAILY_FAILURE_CAP) {
      const notify = await claimNotice(client, userId, purpose, now);
      await client.query('commit');
      if (notify) onLocked?.();
      return { error: 'flow_locked' };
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
  onLocked?: LockNotice,
): Promise<'ok' | 'invalid' | 'expired' | 'locked'> {
  const now = clock.now();
  let notify = false;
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
    const daily = await dailyUsage(client, userId, purpose, now);
    if (daily.failures >= DAILY_FAILURE_CAP) {
      result = 'locked';
    } else if (!row) {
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
        if (daily.failures + 1 >= DAILY_FAILURE_CAP) notify = await claimNotice(client, userId, purpose, now);
      }
    }
    await client.query('commit');
    if (notify) onLocked?.();
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs the same reads and lock as issueEmailCode for a random id, then rolls back. Used on paths
 * where the account is unknown or unusable, so they cost about the same as a real send.
 */
export async function rehearseIssueEmailCode(db: Pool, clock: Clock, purpose: CodePurpose): Promise<void> {
  const now = clock.now();
  const fakeId = randomUUID();
  const client = await db.connect();
  try {
    await client.query('begin');
    await client.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`email_code:${fakeId}`]);
    await client.query(
      'select count(*)::int as n from email_codes where user_id = $1 and purpose = $3 and created_at > $2',
      [fakeId, new Date(now.getTime() - SEND_WINDOW_MS), purpose],
    );
    await dailyUsage(client, fakeId, purpose, now);
    await client.query('update email_codes set used_at = $3 where user_id = $1 and purpose = $2 and used_at is null', [
      fakeId,
      purpose,
      now,
    ]);
  } finally {
    await client.query('rollback').catch(() => undefined);
    client.release();
  }
}
