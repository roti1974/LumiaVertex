-- console_role held unrestricted INSERT on invitations, so anyone with that credential could insert
-- a super_admin invitation with a token hash of their choosing. Creating an invitation now goes
-- through this function, which only issues company_admin / member invitations for a company.
revoke insert on invitations from console_role;

create function create_company_invitation(
  p_company_id uuid,
  p_email text,
  p_role text,
  p_token_hash text,
  p_invited_by uuid,
  p_expires_at timestamptz
) returns uuid
  language plpgsql security definer
  set search_path = pg_catalog, public
as $$
declare
  new_id uuid;
begin
  if p_company_id is null then
    raise exception 'create_company_invitation: company_id is required' using errcode = '22023';
  end if;
  if p_role is null or p_role not in ('company_admin', 'member') then
    raise exception 'create_company_invitation: role must be company_admin or member' using errcode = '22023';
  end if;
  insert into public.invitations (company_id, email, role, token_hash, invited_by, expires_at, created_at)
  values (p_company_id, p_email, p_role, p_token_hash, p_invited_by, p_expires_at, now())
  returning id into new_id;
  return new_id;
end;
$$;
revoke all on function create_company_invitation(uuid, text, text, text, uuid, timestamptz) from public;
revoke all on function create_company_invitation(uuid, text, text, text, uuid, timestamptz) from app_control;
grant execute on function create_company_invitation(uuid, text, text, text, uuid, timestamptz) to console_role;
