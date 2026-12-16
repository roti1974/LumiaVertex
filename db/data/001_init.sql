-- Company data database. Tables are owned by the migration/admin role, never by app_data.

do $$
begin
  execute format('revoke connect on database %I from public', current_database());
  execute format('revoke connect on database %I from console_role', current_database());
  execute format('grant connect on database %I to app_data', current_database());
end $$;

create table cards (
  id uuid primary key default gen_random_uuid(),
  company_id uuid not null,
  title text not null,
  body text,
  created_at timestamptz not null default now()
);
create index cards_company_idx on cards (company_id);

alter table cards enable row level security;
alter table cards force row level security;

create policy cards_company_isolation on cards
  for all
  using (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
  with check (company_id = nullif(current_setting('app.company_id', true), '')::uuid);

grant usage on schema public to app_data;
grant select, insert, update, delete on cards to app_data;
