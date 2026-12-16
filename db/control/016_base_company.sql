create table base_company (
  singleton boolean primary key default true check (singleton),
  company_id uuid not null unique references companies(id)
);
create table base_industry_guides (
  industry text not null,
  sub_industry text not null,
  instructions text not null,
  primary key (industry, sub_industry)
);
grant select on base_company, base_industry_guides to app_control;
grant select, insert on base_company to console_role;
grant select, insert, update on base_industry_guides to console_role;
