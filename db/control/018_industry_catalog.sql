create table industry_catalog (
  industry text not null,
  sub_industry text not null
);
create unique index industry_catalog_pair on industry_catalog (lower(industry), lower(sub_industry));
insert into industry_catalog values
  ('Supply chain and logistics', 'Freight forwarding'),
  ('Supply chain and logistics', 'Customs brokerage'),
  ('Supply chain and logistics', 'Third-party logistics'),
  ('Supply chain and logistics', 'Warehousing and fulfilment'),
  ('Supply chain and logistics', 'Supply chain management'),
  ('Transport and distribution', 'Road freight'),
  ('Transport and distribution', 'Ocean freight'),
  ('Transport and distribution', 'Air cargo'),
  ('Transport and distribution', 'Rail and intermodal'),
  ('Transport and distribution', 'Last-mile delivery'),
  ('Supply chain', 'Freight forwarding');
insert into industry_catalog (industry, sub_industry)
select industry, sub_industry from dictionary_templates
union select industry, sub_industry from base_industry_guides
union select industry, sub_industry from default_card_sets where industry <> ''
on conflict do nothing;
grant select, insert on industry_catalog to console_role;
grant select on industry_catalog to app_control;

alter table dictionary_templates add column name text not null default 'Default';
alter table dictionary_templates drop constraint dictionary_templates_pkey;
alter table dictionary_templates add primary key (industry, sub_industry, kind, name);
