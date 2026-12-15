-- Sessions: CSRF token and an absolute deadline separate from the sliding idle expiry (expires_at).
alter table sessions add column csrf_token text not null default '';
alter table sessions add column absolute_expires_at timestamptz not null default now();
