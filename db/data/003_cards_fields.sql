-- Phase 1a: full card fields (design section 11), optimistic version, edit history, first-load seeding marker.

alter table cards rename column body to what;
update cards set what = '' where what is null;
alter table cards
  alter column what set default '',
  alter column what set not null,
  add column examples text not null default '',
  add column evidence text not null default '',
  add column source_proof text not null default '',
  add column kpis text not null default '',
  add column impact_inputs text not null default '',
  add column impact_result text not null default '',
  add column notes text not null default '',
  add column status text not null default 'idea'
    check (status in ('idea', 'assessing', 'planned', 'in_progress', 'live', 'parked')),
  add column priority text not null default 'medium' check (priority in ('high', 'medium', 'low')),
  add column lane text not null default 'General' check (char_length(lane) between 1 and 80),
  add column stage text not null default '' check (char_length(stage) <= 80),
  add column position integer not null default 0,
  add column version integer not null default 1,
  add column updated_at timestamptz not null default now(),
  add column updated_by uuid;
alter table cards add constraint cards_title_len check (char_length(title) between 1 and 200);
create index cards_order_idx on cards (company_id, lane, position, created_at);

-- Who changed what on a card. Append-only for the application role.
create table card_events (
  id uuid primary key default gen_random_uuid(),
  seq bigint generated always as identity,
  company_id uuid not null,
  card_id uuid not null,
  user_id uuid,
  acting_super_admin_id uuid,
  changes jsonb not null,
  created_at timestamptz not null default now()
);
create index card_events_card_idx on card_events (company_id, card_id, created_at);
alter table card_events enable row level security;
alter table card_events force row level security;
create policy card_events_company_isolation on card_events
  for all
  using (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
  with check (company_id = nullif(current_setting('app.company_id', true), '')::uuid);
grant select, insert on card_events to app_data;

-- Marks that a company's board has received its starting cards (copied once, on first load).
create table board_state (
  company_id uuid primary key,
  seeded_at timestamptz not null default now()
);
alter table board_state enable row level security;
alter table board_state force row level security;
create policy board_state_company_isolation on board_state
  for all
  using (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
  with check (company_id = nullif(current_setting('app.company_id', true), '')::uuid);
grant select, insert on board_state to app_data;
