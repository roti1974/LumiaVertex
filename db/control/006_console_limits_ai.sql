-- Super admin console: usage limits, usage counters, AI settings; tighten console_role.

-- Limits: nullable bigint = unlimited. Replaces the placeholder columns.
alter table usage_limits drop column monthly_limit;
alter table usage_limits drop column used_this_month;
alter table usage_limits add column tokens_per_day bigint check (tokens_per_day > 0);
alter table usage_limits add column tokens_per_week bigint check (tokens_per_week > 0);
alter table usage_limits add column tokens_per_month bigint check (tokens_per_month > 0);
alter table usage_limits add column max_rows_per_query bigint check (max_rows_per_query > 0);

-- One row of defaults, copied into usage_limits when a company is created.
create table default_limits (
  singleton boolean primary key default true check (singleton),
  tokens_per_day bigint check (tokens_per_day > 0),
  tokens_per_week bigint check (tokens_per_week > 0),
  tokens_per_month bigint check (tokens_per_month > 0),
  max_rows_per_query bigint check (max_rows_per_query > 0),
  updated_at timestamptz not null default now()
);
insert into default_limits (singleton) values (true);

insert into usage_limits (company_id)
  select id from companies where id not in (select company_id from usage_limits);

-- Token counters per company per UTC day; today/week/month are summed from this.
create table usage_daily (
  company_id uuid not null references companies (id),
  day date not null,
  tokens bigint not null default 0 check (tokens >= 0),
  primary key (company_id, day)
);

-- Platform AI settings (single row). The key is stored encrypted; only the last 4 characters are kept in clear.
create table ai_settings (
  singleton boolean primary key default true check (singleton),
  api_key_enc text,
  api_key_last4 text,
  default_model text not null default 'claude-sonnet-4-5' check (default_model ~ '^[a-z0-9.-]+$'),
  updated_at timestamptz not null default now()
);
insert into ai_settings (singleton) values (true);

create table company_ai_settings (
  company_id uuid primary key references companies (id),
  model text check (model ~ '^[a-z0-9.-]+$'),
  updated_at timestamptz not null default now()
);

-- Application role.
grant select, insert, update on usage_daily to app_control;
grant select on default_limits, ai_settings, company_ai_settings to app_control;

-- Console role: exactly what the console needs. No DELETE anywhere; the key is cleared by UPDATE to null.
revoke all on companies, users, invitations, usage_limits, login_events from console_role;
grant select on companies to console_role;
grant insert on companies, users, invitations, audit_events to console_role;
grant update (status) on companies to console_role;
grant select (id, company_id, email, role, status, totp_enabled, failed_attempts, locked_until, last_login_at, created_at)
  on users to console_role;
grant select (id) on invitations to console_role;
grant select on login_events to console_role;
grant select, insert, update on usage_limits to console_role;
grant select, update on default_limits to console_role;
grant select on usage_daily to console_role;
grant select (singleton, api_key_last4, default_model, updated_at) on ai_settings to console_role;
grant update on ai_settings to console_role;
grant select, insert, update on company_ai_settings to console_role;
