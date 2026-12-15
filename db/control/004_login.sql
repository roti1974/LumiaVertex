-- Login flow: failed-password window and short-lived pending logins.
alter table users add column failed_window_start timestamptz;

create table pending_logins (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique,
  user_id uuid references users (id),
  step text not null check (step in ('code', 'totp')),
  attempts integer not null default 0,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);
create index pending_logins_expires_idx on pending_logins (expires_at);

grant select, insert, update, delete on pending_logins to app_control;
