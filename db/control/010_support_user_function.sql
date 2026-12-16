-- console_role may no longer insert users rows at all (a column grant would still allow any role,
-- e.g. super_admin). Creating a company's support user goes through this function, which can only
-- insert role 'support' with no password for an existing company.
revoke insert on users from console_role;

create function create_support_user(target uuid, at timestamptz) returns uuid
  language sql security definer
  set search_path = pg_catalog, public
as $$
  insert into public.users (company_id, email, role, password_hash, created_at)
  values (target, 'support+' || target::text || '@vertexlumia.invalid', 'support', null, at)
  returning id;
$$;
revoke all on function create_support_user(uuid, timestamptz) from public;
grant execute on function create_support_user(uuid, timestamptz) to console_role, app_control;
