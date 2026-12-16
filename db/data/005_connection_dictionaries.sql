alter table connections add unique (company_id, id);
alter table oauth_pending add column provider text not null default 'salesforce' check (provider in ('salesforce', 'hubspot'));

create table connection_dictionaries (
  company_id uuid not null,
  connection_id uuid not null,
  industry text not null,
  sub_industry text not null,
  dictionary text not null,
  instructions text not null,
  reviewed_by uuid,
  reviewed_at timestamptz,
  draft text,
  drafted_at timestamptz,
  primary key (company_id, connection_id),
  foreign key (company_id, connection_id) references connections (company_id, id) on delete cascade
);

alter table connection_dictionaries enable row level security;
alter table connection_dictionaries force row level security;
create policy connection_dictionaries_company_isolation on connection_dictionaries for all
  using (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
  with check (company_id = nullif(current_setting('app.company_id', true), '')::uuid);

grant select, insert, update, delete on connection_dictionaries to app_data;

create table connection_dictionary_settings (
  company_id uuid not null,
  connection_id uuid not null,
  industry text not null,
  sub_industry text not null,
  sample_size integer not null check (sample_size between 1 and 100),
  instructions text not null default '',
  primary key (company_id, connection_id),
  foreign key (company_id, connection_id) references connections (company_id, id) on delete cascade
);

alter table connection_dictionary_settings enable row level security;
alter table connection_dictionary_settings force row level security;
create policy connection_dictionary_settings_company_isolation on connection_dictionary_settings for all
  using (company_id = nullif(current_setting('app.company_id', true), '')::uuid)
  with check (company_id = nullif(current_setting('app.company_id', true), '')::uuid);

grant select, insert, update, delete on connection_dictionary_settings to app_data;
