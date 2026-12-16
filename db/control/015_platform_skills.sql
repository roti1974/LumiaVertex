create table platform_skills (
  key text primary key check (key in ('card_coach', 'stage_investigator')),
  instructions text not null check (length(instructions) between 1 and 4000),
  version integer not null default 1
);
insert into platform_skills (key, instructions) values
  ('card_coach', 'For Play, draft the issue, the next action, and any missing evidence. For Chat, answer the latest question and ask a focused follow-up when needed. Use the card examples to understand the workflow.'),
  ('stage_investigator', 'Investigate the selected supply-chain stage, identify measurable bottlenecks, and propose evidence-backed automation candidates for review.');
grant select on platform_skills to app_control;
grant select, update (instructions, version) on platform_skills to console_role;
