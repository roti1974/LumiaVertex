create table sample_reference (
  company_id uuid primary key,
  industry text not null,
  sub_industry text not null,
  fingerprint text not null,
  context_enc text not null
);

create table sample_reference_files (
  company_id uuid not null references sample_reference(company_id) on delete cascade,
  name text not null,
  contents_enc text not null,
  primary key (company_id, name)
);

create table card_research_runs (
  id uuid primary key,
  company_id uuid not null,
  card_id uuid not null references cards(id) on delete cascade,
  card_version integer not null,
  user_id uuid not null,
  kind text not null check (kind in ('play', 'chat')),
  status text not null check (status in ('running', 'completed', 'cancelled', 'failed')),
  question_enc text not null,
  result_enc text,
  error text,
  created_at timestamptz not null default now(),
  finished_at timestamptz
);
create index card_research_history on card_research_runs (company_id, card_id, created_at desc);
create unique index card_research_one_running on card_research_runs (company_id, card_id) where status = 'running';

do $$
declare table_name text;
begin
  foreach table_name in array array['sample_reference', 'sample_reference_files', 'card_research_runs']
  loop
    execute format('alter table %I enable row level security', table_name);
    execute format('alter table %I force row level security', table_name);
    execute format(
      'create policy company_isolation on %I using (company_id = nullif(current_setting(''app.company_id'', true), '''')::uuid) with check (company_id = nullif(current_setting(''app.company_id'', true), '''')::uuid)',
      table_name
    );
    execute format('grant select, insert, update, delete on %I to app_data', table_name);
  end loop;
end $$;
