-- Per-row salt for email code hashes (SHA-256 of salt || code).
alter table email_codes add column salt text not null default '';
