-- Only authenticated, allowlisted Edge handlers use these service-role RPCs.
-- The audit log is the source for both historical and new review activity.
create index if not exists admin_audit_sighting_activity_idx
  on public.admin_audit_log (entity_id, id desc) where entity_type = 'sighting';

create or replace function public.ffwg_sighting_activity(p_ids uuid[])
returns table (sighting_id uuid, verified_by text, verified_at timestamptz, viewers jsonb)
language sql stable security invoker set search_path = '' as $$
  select s.id,
         case when latest.status = 'verified' then latest.admin_email end,
         case when latest.status = 'verified' then latest.created_at end,
         coalesce(views.people, '[]'::jsonb)
  from public.sightings s
  left join lateral (
    select l.admin_email, l.created_at, l.details->>'status' as status
    from public.admin_audit_log l
    where l.entity_type = 'sighting' and l.entity_id = s.id::text
      and l.action in ('update_sighting_status', 'update_sighting', 'support_status_correction')
      and l.details->>'status' is not null
    order by l.id desc limit 1
  ) latest on s.status = 'verified'
  left join lateral (
    select jsonb_agg(jsonb_build_object('email', v.admin_email, 'at', v.last_seen, 'count', v.opens)
                     order by v.last_seen desc, v.admin_email) as people
    from (
      select l.admin_email, max(l.created_at) as last_seen, count(*) as opens
      from public.admin_audit_log l
      where l.entity_type = 'sighting' and l.entity_id = s.id::text and l.action = 'view_sighting'
      group by l.admin_email
    ) v
  ) views on true
  where s.id = any(p_ids);
$$;
revoke all on function public.ffwg_sighting_activity(uuid[]) from public, anon, authenticated;
grant execute on function public.ffwg_sighting_activity(uuid[]) to service_role;

-- Serialize status transitions and write their attribution in the same transaction.
-- A second save of the same status must not replace the original verifier.
create or replace function public.ffwg_review_sighting(
  p_id uuid, p_actor text, p_action text, p_status text default null, p_notes text default null
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  previous_status text;
  summary jsonb;
begin
  perform 1 from public.admin_allowlist where email = p_actor and active for share;
  if not found then raise insufficient_privilege; end if;
  select status into previous_status from public.sightings where id = p_id for update;
  if not found then return null; end if;

  if p_action = 'view' then
    insert into public.admin_audit_log (admin_email, action, entity_type, entity_id, details)
    values (p_actor, 'view_sighting', 'sighting', p_id::text, '{}'::jsonb);
  elsif p_action in ('status', 'status_and_notes') then
    if p_status is null or p_status not in ('new','reviewing','verified','unverified','duplicate','archived')
      then raise invalid_parameter_value; end if;
    if p_status <> previous_status then
      update public.sightings set status = p_status where id = p_id;
      insert into public.admin_audit_log (admin_email, action, entity_type, entity_id, details)
      values (p_actor, 'update_sighting_status', 'sighting', p_id::text,
              jsonb_build_object('fields', array['status'], 'status', p_status, 'previous_status', previous_status));
    end if;
    if p_action = 'status_and_notes' then
      update public.sightings set internal_notes = left(coalesce(p_notes,''),10000) where id = p_id;
      insert into public.admin_audit_log (admin_email, action, entity_type, entity_id, details)
      values (p_actor, 'update_sighting', 'sighting', p_id::text, jsonb_build_object('fields', array['internal_notes']));
    end if;
  else
    raise invalid_parameter_value;
  end if;
  select to_jsonb(a) into summary from public.ffwg_sighting_activity(array[p_id]) a;
  return jsonb_build_object('status', case when p_action = 'view' then previous_status else p_status end,
                            'activity', summary);
end;
$$;
revoke all on function public.ffwg_review_sighting(uuid,text,text,text,text) from public, anon, authenticated;
grant execute on function public.ffwg_review_sighting(uuid,text,text,text,text) to service_role;

-- Supabase Auth updates email only after the confirmation flow completes.
-- A pending email_change or a profile metadata edit never moves access.
create schema if not exists ffwg_private;
revoke all on schema ffwg_private from public, anon, authenticated;
create or replace function ffwg_private.move_confirmed_admin_email()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  before_email text := lower(trim(old.email));
  after_email text := lower(trim(new.email));
  member_role text;
begin
  -- Auth's own transactions can have no request JWT. A JWT, if present, must
  -- identify this user. Only the Auth table trigger can invoke this function.
  if tg_table_schema <> 'auth' or tg_table_name <> 'users' or tg_op <> 'UPDATE'
     or old.id is distinct from new.id or (auth.uid() is not null and auth.uid() <> new.id) then
    raise insufficient_privilege;
  end if;
  if before_email is null or before_email = after_email or old.email_confirmed_at is null then
    return new;
  end if;
  select role into member_role from public.admin_allowlist where email = before_email and active for update;
  if not found then return new; end if;
  if nullif(after_email, '') is null or new.email_confirmed_at is null
     or exists (select 1 from public.admin_allowlist where lower(email) = after_email) then
    raise exception 'Cannot transfer this sign-in address';
  end if;
  update public.admin_allowlist set email = after_email where email = before_email and active;
  insert into public.admin_audit_log (admin_email, action, entity_type, entity_id, details)
  values (before_email, 'change_own_email', 'admin_allowlist', after_email,
          jsonb_build_object('role', member_role, 'user_id', new.id));
  return new;
end;
$$;
revoke all on function ffwg_private.move_confirmed_admin_email() from public, anon, authenticated;
create trigger ffwg_confirmed_admin_email after update of email on auth.users
  for each row when (old.email is distinct from new.email)
  execute function ffwg_private.move_confirmed_admin_email();
