-- Operations-system addresses need the super admin's approval before the app calls them. Kept in the
-- control database so the console (which has no access to company data) can decide them. Holds the
-- address only, never a credential.
create table connection_approvals (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null references companies (id),
  address text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  requested_by uuid references users (id),
  requested_at timestamptz not null,
  decided_by uuid references users (id),
  decided_at timestamptz,
  note text,
  unique (company_id, address)
);
create index connection_approvals_status_idx on connection_approvals (status, requested_at);

grant select, insert on connection_approvals to app_control;
-- A rejected address may be asked for again (back to pending); the app cannot approve.
grant update (status, requested_by, requested_at) on connection_approvals to app_control;
grant select on connection_approvals to console_role;
grant update (status, decided_by, decided_at, note) on connection_approvals to console_role;

-- The app role may only move a rejected request back to pending, never approve one.
create function connection_approvals_app_guard() returns trigger
language plpgsql as $$
begin
  if current_user = 'app_control' and not (old.status = 'rejected' and new.status = 'pending') then
    raise exception 'connection approval: not allowed for the application role';
  end if;
  return new;
end $$;
create trigger connection_approvals_app_guard before update on connection_approvals
  for each row execute function connection_approvals_app_guard();
