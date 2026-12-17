create table default_card_sets (
  id uuid primary key default gen_random_uuid(),
  industry text not null,
  sub_industry text not null,
  check ((industry = '') = (sub_industry = ''))
);
create unique index default_card_sets_scope on default_card_sets (lower(industry), lower(sub_industry));
insert into default_card_sets (id, industry, sub_industry)
values ('00000000-0000-4000-8000-000000000001', '', '');

alter table default_cards add column set_id uuid not null
  default '00000000-0000-4000-8000-000000000001' references default_card_sets(id);
create index default_cards_set_order on default_cards (set_id, position, id);
alter table companies add column default_card_set_id uuid not null
  default '00000000-0000-4000-8000-000000000001' references default_card_sets(id);
grant select, insert on default_card_sets to console_role;
grant select on default_card_sets to app_control;
