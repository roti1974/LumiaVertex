-- Suspending a company revokes its sessions (including "log in as" sessions acting on it), so
-- unsuspending cannot bring old sessions back. console_role still has no access to sessions.
create function console_revoke_company_sessions(target uuid) returns void
  language sql security definer
  set search_path = pg_catalog, public
as $$
  update public.sessions s set revoked_at = now()
  where s.revoked_at is null
    and (s.acting_company_id = target
         or exists (select 1 from public.users u where u.id = s.user_id and u.company_id = target));
$$;
revoke all on function console_revoke_company_sessions(uuid) from public;
grant execute on function console_revoke_company_sessions(uuid) to console_role;
