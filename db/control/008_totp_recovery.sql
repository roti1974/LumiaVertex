-- Authenticator recovery from the super admin console, keeping console_role least-privilege.

-- Only the authenticator columns of users; nothing else on users becomes writable.
grant update (totp_secret, totp_enabled, totp_last_step, totp_failures, totp_locked_until) on users to console_role;

-- console_role has no access to sessions (token hashes). This function can only revoke one user's
-- live sessions, so the console can end them in the same transaction as the reset.
create function console_revoke_user_sessions(target uuid) returns void
  language sql security definer
  set search_path = pg_catalog, public
as $$
  update public.sessions set revoked_at = now() where user_id = target and revoked_at is null;
$$;
revoke all on function console_revoke_user_sessions(uuid) from public;
grant execute on function console_revoke_user_sessions(uuid) to console_role;
