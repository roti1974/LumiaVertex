alter table cards add column investigation_guide text not null default '';
alter table sample_reference add column skill_enc text;
alter table sample_reference add column skill_version integer not null default 1;
