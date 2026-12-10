-- 2026-12-10: an owner changed their own role to front office by mistake while setting up staff, and lost
-- Settings. Nobody can now change their own role or turn off their own access (another owner must do it),
-- and accepting an invitation never lowers an existing owner.

create or replace function public.update_member(
  p_membership_id uuid,
  p_role public.member_role default null,
  p_active boolean default null,
  p_title text default null,
  p_can_view_costs boolean default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  m public.memberships;
  remaining_owners integer;
begin
  select * into m from public.memberships where id = p_membership_id for update;
  if m.id is null or not app.is_owner(m.business_id) then
    raise exception 'Only an owner can change staff access.' using errcode = '42501';
  end if;
  if p_role = 'sales' then
    raise exception 'That role is no longer used.' using errcode = 'P0001';
  end if;
  if m.user_id = (select auth.uid()) and ((p_role is not null and p_role <> m.role) or p_active is false) then
    raise exception 'You can''t change your own role or turn off your own access. Ask another owner to do it.' using errcode = 'P0001';
  end if;

  update public.memberships set
    role = coalesce(p_role, role),
    status = case when p_active is null then status when p_active then 'active'::public.member_status else 'deactivated'::public.member_status end,
    deactivated_at = case when p_active is false then now() when p_active then null else deactivated_at end,
    title = case when p_title is null then title else nullif(btrim(p_title), '') end,
    can_view_costs = coalesce(p_can_view_costs, can_view_costs)
  where id = p_membership_id;

  select count(*) into remaining_owners from public.memberships
    where business_id = m.business_id and role = 'owner' and status = 'active';
  if remaining_owners = 0 then
    raise exception 'A business must keep at least one active owner.' using errcode = 'P0001';
  end if;
end;
$$;
comment on function public.update_member is
  'Intentional SECURITY DEFINER: owner-only check inside; nobody changes their own role or access; keeps at least one active owner.';

create or replace function public.accept_invitation(p_token text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_email text := lower((select auth.jwt()) ->> 'email');
  inv public.invitations;
begin
  if v_uid is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;

  select * into inv from public.invitations
    where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex')
    for update;

  if inv.id is null or inv.revoked_at is not null or inv.accepted_at is not null or inv.expires_at < now() then
    raise exception 'This invitation is invalid or has expired. Ask the owner for a new link.' using errcode = 'P0001';
  end if;
  if inv.email <> v_email then
    raise exception 'This invitation was sent to a different email address.' using errcode = '42501';
  end if;

  -- An active owner keeps owning: an invitation never lowers them.
  insert into public.memberships (business_id, user_id, role, invited_by)
  values (inv.business_id, v_uid, inv.role, inv.invited_by)
  on conflict (business_id, user_id)
    do update set
      role = case when public.memberships.role = 'owner' and public.memberships.status = 'active'
                  then public.memberships.role else excluded.role end,
      status = 'active', deactivated_at = null;

  update public.invitations set accepted_at = now(), accepted_by = v_uid where id = inv.id;
  return inv.business_id;
end;
$$;
comment on function public.accept_invitation is
  'Intentional SECURITY DEFINER: token hash + matching email + expiry checked inside; never lowers an active owner.';
