import type { Pool } from '../db/pools.js';

export type LoginEventKind =
  | 'password_ok'
  | 'password_fail'
  | 'code_ok'
  | 'code_fail'
  | 'locked'
  | 'logout'
  | 'password_reset'
  | 'login_as_start'
  | 'login_as_end';

export async function recordLoginEvent(
  db: Pool,
  e: {
    userId: string | null;
    companyId: string | null;
    email: string;
    ip: string;
    userAgent: string;
    kind: LoginEventKind;
    actingSuperAdminId?: string;
  },
): Promise<void> {
  await db.query(
    `insert into login_events (company_id, user_id, email, outcome, ip, user_agent, detail)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      e.companyId,
      e.userId,
      e.email,
      e.kind,
      e.ip,
      e.userAgent,
      // "Log in as" acts through the company's support user; the label is what history shows for it.
      e.actingSuperAdminId ? JSON.stringify({ actingSuperAdminId: e.actingSuperAdminId, label: 'Platform support' }) : null,
    ],
  );
}
