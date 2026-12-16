-- Control database: companies, users, sessions, login history, limits. No company content.

do $$
begin
  execute format('revoke connect on database %I from public', current_database());
  execute format('grant connect on database %I to app_control, console_role', current_database());
end $$;

create table companies (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  status text not null default 'active' check (status in ('active', 'suspended')),
  created_at timestamptz not null default now()
);

create table users (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references companies (id),
  email text not null,
  role text not null check (role in ('super_admin', 'company_admin', 'member', 'support')),
  status text not null default 'active' check (status in ('active', 'removed')),
  password_hash text,
  totp_secret text,
  totp_enabled boolean not null default false,
  failed_attempts integer not null default 0,
  locked_until timestamptz,
  last_login_at timestamptz,
  session_epoch integer not null default 0,
  created_at timestamptz not null default now()
);
create unique index users_email_idx on users (lower(email));
create index users_company_idx on users (company_id);

create table invitations (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references companies (id),
  email text not null,
  role text not null check (role in ('super_admin', 'company_admin', 'member')),
  token_hash text not null unique,
  invited_by uuid references users (id),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id),
  token_hash text not null unique,
  acting_company_id uuid references companies (id),
  login_as_by uuid references users (id),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create index sessions_user_idx on sessions (user_id);

create table email_codes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users (id),
  code_hash text not null,
  purpose text not null,
  attempts integer not null default 0,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index email_codes_user_idx on email_codes (user_id, created_at);

create table login_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references companies (id),
  user_id uuid references users (id),
  email text,
  outcome text not null,
  ip text,
  user_agent text,
  detail jsonb,
  created_at timestamptz not null default now()
);
create index login_events_created_idx on login_events (created_at);
create index login_events_company_idx on login_events (company_id, created_at);

create table audit_events (
  id uuid primary key default gen_random_uuid(),
  company_id uuid references companies (id),
  actor_user_id uuid references users (id),
  action text not null,
  detail jsonb,
  created_at timestamptz not null default now()
);
create index audit_events_created_idx on audit_events (created_at);

create table usage_limits (
  company_id uuid primary key references companies (id),
  monthly_limit integer,
  used_this_month integer not null default 0,
  updated_at timestamptz not null default now()
);

grant usage on schema public to app_control, console_role;

-- Application: full access, except audit tables are append-only.
grant select, insert, update, delete on
  companies, users, invitations, sessions, email_codes, usage_limits to app_control;
grant select, insert on login_events, audit_events to app_control;

-- Console: read-only view of companies, users, history and usage; manages limits.
grant select on companies, users, login_events to console_role;
grant select, insert, update on usage_limits to console_role;
