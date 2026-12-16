alter table connection_dictionaries add column draft_instructions text;

create table cross_system_mappings (
  company_id uuid primary key,
  draft text,
  drafted_at timestamptz,
  approved text,
  reviewed_by uuid,
  reviewed_at timestamptz,
  run_id uuid,
  started_at timestamptz,
  last_error_at timestamptz
);

alter table cross_system_mappings enable row level security;
alter table cross_system_mappings force row level security;
create policy cross_system_mappings_company_isolation on cross_system_mappings for all
  using (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
  with check (company_id = nullif(current_setting('app.company_id', true), '')::uuid);

grant select, insert, update, delete on cross_system_mappings to app_data;
