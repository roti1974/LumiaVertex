-- Authenticator app (TOTP): replay protection, per-user failure cap, and a setup step for super admins.
alter table users add column totp_last_step bigint;
alter table users add column totp_failures integer not null default 0;
alter table users add column totp_locked_until timestamptz;

alter table pending_logins drop constraint pending_logins_step_check;
alter table pending_logins add constraint pending_logins_step_check
  check (step in ('code', 'totp', 'totp_setup'));
