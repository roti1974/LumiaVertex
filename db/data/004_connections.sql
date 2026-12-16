-- Phase 1b: connections to each company's own systems. All company content, all under row-level security.

create table connections (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  kind text not null check (kind in ('hubspot', 'salesforce', 'operations')),
  -- Operations system: the MCP server address. Salesforce: the org's instance URL (from sign-in).
  address text,
  -- Encrypted JSON of this connection's secrets (per-company key). Never returned by the API.
  secret_enc text,
  secret_last4 text,
  account_label text,
  -- Tools the system offers (last listed) and the ones the company admin allowed.
  tools jsonb not null default '[]'::jsonb,
  allowed_tools text[] not null default '{}',
  budget_per_minute integer not null default 60 check (budget_per_minute between 1 and 10000),
  budget_per_day integer not null default 5000 check (budget_per_day between 1 and 10000000),
  last_test_at timestamptz,
  last_test_ok boolean,
  last_test_message text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid,
  unique (company_id, kind)
);

-- Who changed what on a connection. Append-only for the application role; never holds secrets.
create table connection_events (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  company_id uuid not null,
  kind text not null,
  user_id uuid,
  acting_super_admin_id uuid,
  action text not null,
  detail jsonb,
  created_at timestamptz not null default now()
);
create index connection_events_idx on connection_events (company_id, kind, seq);

-- Request budget counters: one row per connection per minute bucket and per day bucket.
create table connection_usage (
  company_id uuid not null,
  kind text not null,
  bucket text not null check (bucket in ('minute', 'day')),
  bucket_start timestamptz not null,
  used integer not null default 0,
  primary key (company_id, kind, bucket, bucket_start)
);

-- What is in each system: aggregates only (objects, fields, fill rates, picklist values, counts).
create table system_profiles (
  company_id uuid not null,
  kind text not null,
  profile jsonb not null,
  built_at timestamptz not null,
  built_by uuid,
  primary key (company_id, kind)
);

-- Masking choices that differ from the defaults. mode: masked | unmasked | excluded.
create table field_masks (
  company_id uuid not null,
  kind text not null,
  object text not null,
  field text not null,
  mode text not null check (mode in ('masked', 'unmasked', 'excluded')),
  updated_at timestamptz not null,
  updated_by uuid,
  primary key (company_id, kind, object, field)
);

-- Salesforce sign-in in progress. The return from Salesforce carries no session cookie (SameSite strict),
-- so tokens wait here until the same user, signed in, confirms from the app (single use, 10 minutes).
create table oauth_pending (
  state_hash text primary key,
  company_id uuid not null,
  user_id uuid not null,
  session_id uuid not null,
  verifier_enc text not null,
  token_enc text,
  address text,
  account_label text,
  created_at timestamptz not null,
  expires_at timestamptz not null,
  used_at timestamptz
);

do $$
declare t text;
begin
  foreach t in array array['connections', 'connection_events', 'connection_usage', 'system_profiles', 'field_masks', 'oauth_pending']
  loop
    execute format('alter table %I enable row level security', t);
    execute format('alter table %I force row level security', t);
    execute format(
      'create policy %I on %I for all using (company_id = nullif(current_setting(''app.company_id'', true), '''')::uuid) '
      'with check (company_id = nullif(current_setting(''app.company_id'', true), '''')::uuid)',
      t || '_company_isolation', t);
  end loop;
end $$;

grant select, insert, update, delete on connections, connection_usage, system_profiles, field_masks, oauth_pending to app_data;
grant select, insert on connection_events to app_data;
