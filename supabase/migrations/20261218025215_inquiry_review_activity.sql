-- Use the existing private audit trail, keeping message and note contents out of it.
create index if not exists admin_audit_inquiry_activity_idx
  on public.admin_audit_log (entity_id, id desc) where entity_type = 'contact_inquiry';

create function public.ffwg_inquiry_activity(p_ids uuid[])
returns table (inquiry_id uuid, viewers jsonb, saved jsonb, changed jsonb, responded jsonb, revision text)
language sql stable security invoker set search_path = '' as $$
  select q.id, coalesce(v.people, '[]'::jsonb), u.saved, u.changed, u.responded,
    coalesce(u.revision::text,'0')
  from public.contact_inquiries q
  left join lateral (
    select jsonb_agg(jsonb_build_object('email', admin_email, 'at', last_seen, 'count', opens)
                     order by last_seen desc, admin_email) as people
    from (
      select admin_email, max(created_at) as last_seen, count(*) as opens
      from public.admin_audit_log
      where entity_type='contact_inquiry' and entity_id=q.id::text and action='view_contact_inquiry'
      group by admin_email
    ) views
  ) v on true
  left join lateral (
    -- Legacy saves only captured the resulting status. They cannot prove who
    -- changed it. A notes-only save also never takes credit for a response.
    select max(id) as revision,
      (array_agg(stamp order by id desc))[1] as saved,
      (array_agg(stamp order by id desc) filter (where transitioned))[1] as changed,
      (array_agg(stamp order by id desc) filter (where transitioned and status='responded'))[1] as responded
    from (
      select id, details->>'status' as status,
        details->>'previous_status' <> details->>'status' as transitioned,
        jsonb_build_object('email',admin_email,'at',created_at,'status',details->>'status') as stamp
      from public.admin_audit_log
      where entity_type='contact_inquiry' and entity_id=q.id::text and action='update_contact_inquiry'
    ) updates
  ) u on true
  where q.id=any(p_ids);
$$;

-- Only explicit opens and actual edits go through this function. The authenticated
-- handler supplies the actor. Displaying notifications or opening mailto has no effect.
create function public.ffwg_review_inquiry(
  p_id uuid, p_actor text, p_action text, p_status text default null,
  p_notes text default null, p_revision text default null
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  item public.contact_inquiries%rowtype;
  previous text;
  summary jsonb;
  notes_changed boolean;
begin
  if not exists (select 1 from public.admin_allowlist where email=p_actor and active
                 and role in ('owner','admin','reviewer')) then
    raise insufficient_privilege;
  end if;
  select * into item from public.contact_inquiries where id=p_id for update;
  if not found then return null; end if;

  if p_action='view' then
    insert into public.admin_audit_log (admin_email,action,entity_type,entity_id,details)
      values (p_actor,'view_contact_inquiry','contact_inquiry',p_id::text,'{}'::jsonb);
  elsif p_action='save' then
    if p_status is null or p_status not in ('new','reviewing','responded','closed','spam')
       or length(p_notes)>10000 then raise invalid_parameter_value; end if;
    -- Older dashboard clients do not send a revision. Views do not bump it.
    if p_revision is not null and p_revision is distinct from (
      select coalesce(max(id)::text,'0') from public.admin_audit_log
      where entity_type='contact_inquiry' and entity_id=p_id::text and action='update_contact_inquiry'
    ) then return jsonb_build_object('conflict',true); end if;

    previous := item.status;
    notes_changed := coalesce(item.internal_notes,'') <> coalesce(p_notes,'');
    if p_status<>previous or notes_changed then
      update public.contact_inquiries set status=p_status, internal_notes=nullif(p_notes,'')
        where id=p_id returning * into item;
      insert into public.admin_audit_log (admin_email,action,entity_type,entity_id,details)
        values (p_actor,'update_contact_inquiry','contact_inquiry',p_id::text,
          jsonb_build_object('status',p_status,'previous_status',previous,'notes_changed',notes_changed));
    end if;
  else raise invalid_parameter_value;
  end if;

  select to_jsonb(a) into summary from public.ffwg_inquiry_activity(array[p_id]) a;
  return jsonb_build_object('id',item.id,'reference_no',item.reference_no,'submitted_at',item.submitted_at,
    'name',item.name,'email',item.email,'topic',item.topic,'message',item.message,
    'status',item.status,'internal_notes',item.internal_notes,'activity',summary);
end $$;

revoke all on function public.ffwg_inquiry_activity(uuid[]),
  public.ffwg_review_inquiry(uuid,text,text,text,text,text) from public,anon,authenticated;
grant execute on function public.ffwg_inquiry_activity(uuid[]),
  public.ffwg_review_inquiry(uuid,text,text,text,text,text) to service_role;
