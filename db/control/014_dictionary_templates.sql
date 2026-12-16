create table dictionary_templates (
  industry text not null,
  sub_industry text not null,
  kind text not null check (kind in ('salesforce', 'hubspot', 'operations')),
  dictionary text not null,
  instructions text not null,
  primary key (industry, sub_industry, kind)
);

grant select, insert, update on dictionary_templates to console_role;
grant select on dictionary_templates to app_control;
