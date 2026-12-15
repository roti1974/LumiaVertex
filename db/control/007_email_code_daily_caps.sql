-- Per-account daily caps on emailed codes: when one is reached the user is emailed once per 24 h.
create table email_flow_notices (
  user_id uuid not null references users (id),
  purpose text not null,
  notified_at timestamptz not null,
  primary key (user_id, purpose)
);
create index email_codes_user_purpose_idx on email_codes (user_id, purpose, created_at);

grant select, insert, update on email_flow_notices to app_control;
