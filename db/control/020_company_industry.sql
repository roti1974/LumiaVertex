alter table companies add column industry text;
alter table companies add column sub_industry text;
alter table companies add constraint companies_industry_pair_check check ((industry is null) = (sub_industry is null));

update companies c set industry = s.industry, sub_industry = s.sub_industry
from default_card_sets s
where c.default_card_set_id = s.id and s.industry <> '';
