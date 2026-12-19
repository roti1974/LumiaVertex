create table card_source_assessments (
  company_id uuid not null,
  card_id uuid not null references cards(id) on delete cascade,
  card_version integer not null,
  status text not null check (status in ('data_found', 'no_matching_data', 'needs_mapping', 'not_relevant')),
  reason text not null,
  evidence jsonb not null default '[]'::jsonb,
  sources jsonb not null default '[]'::jsonb,
  industry text not null,
  sub_industry text not null,
  skill_draft text not null default '',
  approved_skill text,
  assessed_at timestamptz not null,
  reviewed_by uuid,
  primary key (company_id, card_id)
);

alter table card_source_assessments enable row level security;
alter table card_source_assessments force row level security;
create policy company_isolation on card_source_assessments
  using (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
  with check (company_id = nullif(current_setting('app.company_id', true), '')::uuid);
grant select, insert, update, delete on card_source_assessments to app_data;
