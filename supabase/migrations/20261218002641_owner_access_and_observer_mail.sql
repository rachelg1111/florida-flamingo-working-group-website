-- Bind the single existing owner to their confirmed Auth subject, including
-- across confirmed email changes. Do not guess an owner if the data is wrong.
alter table public.admin_allowlist add column owner_user_id uuid references auth.users(id) on delete restrict;
update public.admin_allowlist a set owner_user_id = u.id
  from auth.users u where a.role='owner' and a.active and lower(u.email)=a.email and u.email_confirmed_at is not null;
do $$ begin
  if (select count(*) from public.admin_allowlist where owner_user_id is not null) <> 1
    then raise exception 'Expected exactly one confirmed owner'; end if;
end $$;
create unique index admin_one_owner on public.admin_allowlist(role) where role='owner';
alter table public.admin_allowlist add constraint admin_owner_identity
  check ((role='owner' and owner_user_id is not null and active)
      or (role<>'owner' and owner_user_id is null));
revoke all on public.admin_allowlist from public, anon, authenticated, service_role;
grant select on public.admin_allowlist to service_role;

-- Only this routine writes membership from the application. Use the signed
-- caller's JWT, never a supplied actor, email claim alone or profile metadata.
create function ffwg_private.manage_access(p_email text, p_role text, p_active boolean, p_create boolean)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor text;
  target text := lower(btrim(p_email));
  prior public.admin_allowlist%rowtype;
begin
  select a.email into actor from public.admin_allowlist a join auth.users u on u.id=a.owner_user_id
    where a.owner_user_id=auth.uid() and a.active and a.role='owner'
      and u.email_confirmed_at is not null and lower(u.email)=a.email for share of a;
  if not found then raise insufficient_privilege; end if;
  if p_role is null or p_role not in ('admin','reviewer') or p_create is null or p_active is null
     or target is null or target=actor or length(target)>254
     or target !~ '^[a-z0-9_+.%''-]+@[a-z0-9-]+([.][a-z0-9-]+)+$'
     or (p_create and not p_active) then raise invalid_parameter_value; end if;
  if p_create then
    insert into public.admin_allowlist(email, role, active) values (target, p_role, true);
  else
    select * into prior from public.admin_allowlist where email=target and role<>'owner' for update;
    if not found then raise no_data_found; end if;
    update public.admin_allowlist set role=p_role, active=p_active where email=target;
  end if;
  insert into public.admin_audit_log (admin_email, action, entity_type, entity_id, details)
    values (actor, case when p_create then 'add_admin_access' else 'update_admin_access' end,
      'admin_allowlist', target, jsonb_build_object('role',p_role,'active',p_active,
      'previous_role',prior.role,'previous_active',prior.active));
  return jsonb_build_object('ok',true);
end $$;
revoke all on function ffwg_private.manage_access(text,text,boolean,boolean) from public,anon,authenticated,service_role;
grant usage on schema ffwg_private to authenticated;
grant execute on function ffwg_private.manage_access(text,text,boolean,boolean) to authenticated;

create function public.ffwg_manage_access(p_email text, p_role text, p_active boolean, p_create boolean)
returns jsonb language sql security invoker set search_path = '' as $$
  select ffwg_private.manage_access(p_email,p_role,p_active,p_create);
$$;
revoke all on function public.ffwg_manage_access(text,text,boolean,boolean) from public,anon,authenticated,service_role;
grant execute on function public.ffwg_manage_access(text,text,boolean,boolean) to authenticated;

alter table public.sightings drop constraint sightings_status_check,
  add constraint sightings_status_check check (status in
    ('new','reviewing','needs_info','verified','unverified','duplicate','archived'));

-- This setting is deliberately not writable by any client or Edge handler.
-- Until approval, neither submission nor review creates an outbound record.
create table public.ffwg_mail_settings (
  singleton boolean primary key default true check (singleton),
  enabled_at timestamptz
);
insert into public.ffwg_mail_settings default values;
create table public.ffwg_observer_mail (
  id uuid primary key default gen_random_uuid(),
  sighting_id uuid not null references public.sightings(id) on delete cascade,
  event text not null check (event in ('submitted','reviewing','needs_info','verified','unverified')),
  message text check(length(message)<=800),
  created_at timestamptz not null default now(),
  state text not null default 'queued' check (state in ('queued','sending','sent','check','superseded')),
  claimed_at timestamptz,
  sent_at timestamptz,
  delivery_id text unique
);
create index ffwg_observer_mail_ready on public.ffwg_observer_mail(created_at) where state='queued';
create index ffwg_observer_mail_sighting on public.ffwg_observer_mail(sighting_id);
create unique index ffwg_one_receipt on public.ffwg_observer_mail(sighting_id) where event='submitted';
alter table public.ffwg_mail_settings enable row level security;
alter table public.ffwg_observer_mail enable row level security;
revoke all on table public.ffwg_mail_settings,public.ffwg_observer_mail from public,anon,authenticated,service_role;
grant select on public.ffwg_mail_settings to service_role;
grant select,insert,update on public.ffwg_observer_mail to service_role;

-- Same rendering for review, the in-dashboard preview, and the delivery worker.
-- Only a valid reference and the explicitly public message are interpolated.
create function public.ffwg_observer_template(p_event text, p_reference text, p_message text default null)
returns jsonb language plpgsql immutable security invoker set search_path = '' as $$
declare
  sender constant text := 'floridaflamingoworkinggroup@gmail.com';
  heading text;
  subject_line text;
  copy text;
  extra text := '';
  note text := nullif(btrim(p_message),'');
  html text;
begin
  if p_reference is null or p_reference !~ '^FFWG-[0-9]{4}-[0-9]{5,19}$' or length(note)>800
    then raise invalid_parameter_value; end if;
  case p_event
    when 'submitted' then
      heading := 'Thank you for your sighting!';
      subject_line := 'We received your flamingo sighting';
      copy := 'We received your report and will review it. If you have more photos or details to share, just reply to this email.';
    when 'reviewing' then
      heading := 'We’re reviewing your report';
      subject_line := 'Your flamingo sighting is under review';
      copy := 'A member of the Florida Flamingo Working Group is reviewing your sighting. We’ll be in touch if we need more information.';
    when 'verified' then
      heading := 'Your sighting is verified!';
      subject_line := 'We verified your flamingo sighting';
      copy := 'Congratulations! We verified your flamingo sighting. Your report helps us understand where flamingos spend time in Florida.';
      extra := '<p style="margin:22px 0"><a href="https://floridaflamingowg.org/sightings-map/" style="display:inline-block;background:#102e35;color:#fff;text-decoration:none;font-weight:bold;padding:12px 18px;border-radius:7px">View the sightings map</a></p><p style="font-size:14px;color:#526665">The public map shows approximate locations to protect the birds.</p>';
    when 'unverified' then
      heading := 'An update on your report';
      subject_line := 'An update on your flamingo sighting';
      copy := 'Thank you for sharing your sighting. We couldn’t verify it with the information available. If you have another photo or remember more details, please reply so we can take another look.';
    when 'needs_info' then
      heading := 'Can you tell us a little more?';
      subject_line := 'A question about your flamingo sighting';
      copy := 'A few more details would help us review your sighting. Please reply with any photos you have or tell us what you noticed about the birds, such as their bills, legs or markings.';
    else raise invalid_parameter_value;
  end case;
  if note is not null and p_event<>'submitted' then
    note := replace(replace(replace(note,'&','&amp;'),'<','&lt;'),'>','&gt;');
    extra := '<div style="background:#f7f5ef;padding:14px 16px;border-left:4px solid #f79781;margin:20px 0;overflow-wrap:anywhere"><strong>A note from our team</strong><br>' ||
      replace(replace(note,chr(13),''),chr(10),'<br>') || '</div>' || extra;
  end if;
  html := '<div style="max-width:570px;margin:0 auto;font:16px/1.55 Arial,Helvetica,sans-serif;color:#183a3e;background:white;overflow-wrap:anywhere;border:1px solid #d6dcd6;border-radius:12px;overflow:hidden">' ||
    '<div style="background:#102e35;color:white;padding:18px 22px;border-top:6px solid #f79781;font:21px/1.35 Georgia,serif">Florida Flamingo Working Group</div>' ||
    '<div style="padding:22px"><div style="color:#526665;font-size:12px;font-weight:bold;letter-spacing:1px">REPORT &nbsp; ' || p_reference ||
    '</div><h1 style="font:normal 28px/1.16 Georgia,serif;color:#102e35;margin:12px 0 16px">' || heading ||
    '</h1><p style="margin:0 0 15px">' || copy || '</p>' || extra ||
    '<p style="margin:22px 0 0">With thanks,<br><strong>Florida Flamingo Working Group</strong></p></div>' ||
    '<div style="background:#f7f5ef;padding:14px 22px;font-size:13px;color:#526665">Questions? Reply to this email or visit <a href="https://floridaflamingowg.org/" style="color:#294d46">our website</a>.</div></div>';
  return jsonb_build_object('event',p_event,'sender',sender,'subject',subject_line || ' · ' || p_reference,'html',html);
end $$;
revoke all on function public.ffwg_observer_template(text,text,text) from public,anon,authenticated;
grant execute on function public.ffwg_observer_template(text,text,text) to service_role;

create function public.ffwg_report_reference(p_time timestamptz, p_number bigint)
returns text language sql immutable strict security invoker set search_path = '' as $$
  select 'FFWG-' || extract(year from p_time at time zone 'UTC')::text || '-' ||
    lpad(p_number::text, greatest(5,length(p_number::text)), '0');
$$;
revoke all on function public.ffwg_report_reference(timestamptz,bigint) from public,anon,authenticated;
grant execute on function public.ffwg_report_reference(timestamptz,bigint) to service_role;

create function public.ffwg_mail_eligible(p_source text, p_email text, p_number bigint)
returns boolean language sql immutable security invoker set search_path = '' as $$
  select coalesce(p_source='website' and p_number is not null and length(p_email)<=254
    and p_email ~* '^[a-z0-9_+.%''-]+@[a-z0-9-]+([.][a-z0-9-]+)+$',false);
$$;
revoke all on function public.ffwg_mail_eligible(text,text,bigint) from public,anon,authenticated;
grant execute on function public.ffwg_mail_eligible(text,text,bigint) to service_role;

-- p_id is null for the owner's sample. A preview never records a view or queues mail.
create function public.ffwg_preview_observer_mail(p_event text, p_id uuid default null, p_message text default null)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  ref text := 'FFWG-' || extract(year from now() at time zone 'UTC')::text || '-00042';
  eligible boolean := true;
  enabled boolean;
begin
  select coalesce(enabled_at <= now(),false) into enabled from public.ffwg_mail_settings;
  if p_id is not null then
    select public.ffwg_report_reference(submitted_at,reference_no),
           public.ffwg_mail_eligible(source,observer_email,reference_no)
      into ref,eligible from public.sightings where id=p_id;
    if not found then return null; end if;
  end if;
  return jsonb_build_object('enabled',coalesce(enabled,false),'eligible',eligible,
      'mail',case when eligible then public.ffwg_observer_template(p_event,ref,p_message) end);
end $$;
revoke all on function public.ffwg_preview_observer_mail(text,uuid,text) from public,anon,authenticated;
grant execute on function public.ffwg_preview_observer_mail(text,uuid,text) to service_role;

create function public.ffwg_queue_observer_mail(p_id uuid, p_event text, p_message text default null)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  report public.sightings%rowtype;
  enabled_at_utc timestamptz;
begin
  select enabled_at into enabled_at_utc from public.ffwg_mail_settings;
  if enabled_at_utc is null or enabled_at_utc>now() then return 'off'; end if;
  select * into report from public.sightings where id=p_id for update;
  if not found or not public.ffwg_mail_eligible(report.source,report.observer_email,report.reference_no)
    then return 'ineligible'; end if;
  if p_event='submitted' then
    if report.submitted_at<enabled_at_utc or report.status<>'new' then return 'skipped'; end if;
    insert into public.ffwg_observer_mail(sighting_id,event) values(p_id,p_event) on conflict do nothing;
    if not found then return 'skipped'; end if;
  else
    if p_event is distinct from report.status then return 'skipped'; end if;
    -- Do not deliver obsolete updates when a report is reclassified before pickup.
    update public.ffwg_observer_mail set state='superseded', message=null
      where sighting_id=p_id and state='queued' and event<>'submitted';
    if p_event not in ('reviewing','verified','unverified','needs_info') then return 'skipped'; end if;
    insert into public.ffwg_observer_mail(sighting_id,event,message) values(p_id,p_event,nullif(btrim(p_message),''));
  end if;
  return 'queued';
end $$;
revoke all on function public.ffwg_queue_observer_mail(uuid,text,text) from public,anon,authenticated;
grant execute on function public.ffwg_queue_observer_mail(uuid,text,text) to service_role;

-- A delivery job must claim one message immediately before sending. A failed
-- or ambiguous delivery is held for reconciliation, never retried blindly.
create function public.ffwg_claim_observer_mail()
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  job record;
begin
  select m.id, m.event, m.message, s.observer_email, public.ffwg_report_reference(s.submitted_at,s.reference_no) ref
    into job from public.ffwg_observer_mail m join public.sightings s on s.id=m.sighting_id
    join public.ffwg_mail_settings c on c.enabled_at<=m.created_at
    where m.state='queued' and (m.event='submitted' or s.status=m.event)
      and public.ffwg_mail_eligible(s.source,s.observer_email,s.reference_no)
      and not exists (select 1 from public.ffwg_observer_mail other
        where other.sighting_id=m.sighting_id and other.id<>m.id and
          (other.state='sending' or (other.state='queued' and other.event='submitted')))
    order by m.created_at,m.id limit 1 for update of m skip locked;
  if not found then return null; end if;
  update public.ffwg_observer_mail set state='sending',claimed_at=now() where id=job.id;
  return public.ffwg_observer_template(job.event,job.ref,job.message)
    || jsonb_build_object('id',job.id,'recipient',job.observer_email);
end $$;
create function public.ffwg_finish_observer_mail(p_id uuid, p_delivery_id text)
returns boolean language plpgsql security invoker set search_path = '' as $$
begin
  update public.ffwg_observer_mail
    set state=case when nullif(btrim(p_delivery_id),'') is null then 'check' else 'sent' end,
        sent_at=case when nullif(btrim(p_delivery_id),'') is not null then now() end,
        delivery_id=nullif(btrim(p_delivery_id),''),
        message=case when nullif(btrim(p_delivery_id),'') is null then message end
    where id=p_id and state in ('sending','check');
  return found;
end $$;
revoke all on function public.ffwg_claim_observer_mail(), public.ffwg_finish_observer_mail(uuid,text) from public,anon,authenticated,service_role;
-- The connected mailbox worker will use the database operator connection.
-- No client or Edge endpoint may claim observer addresses or mark mail sent.

-- Keep the five existing arguments compatible with older deployed handlers.
drop function public.ffwg_review_sighting(uuid,text,text,text,text);
create or replace function public.ffwg_review_sighting(
  p_id uuid, p_actor text, p_action text, p_status text default null, p_notes text default null,
  p_message text default null
) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  previous_status text;
  summary jsonb;
  delivery text := 'skipped';
  actor_role text;
begin
  select role into actor_role from public.admin_allowlist where email = p_actor and active;
  if not found then raise insufficient_privilege; end if;
  if nullif(btrim(p_message),'') is not null and
    (actor_role not in ('owner','admin') or p_action='view' or length(p_message)>800
     or p_status not in ('reviewing','needs_info','verified','unverified')) then raise invalid_parameter_value; end if;
  select status into previous_status from public.sightings where id = p_id for update;
  if not found then return null; end if;

  if p_action = 'view' then
    insert into public.admin_audit_log (admin_email, action, entity_type, entity_id, details)
    values (p_actor, 'view_sighting', 'sighting', p_id::text, '{}'::jsonb);
  elsif p_action in ('status', 'status_and_notes') then
    if p_status is null or p_status not in ('new','reviewing','needs_info','verified','unverified','duplicate','archived')
      then raise invalid_parameter_value; end if;
    if p_status <> previous_status then
      update public.sightings set status = p_status where id = p_id;
      delivery := public.ffwg_queue_observer_mail(p_id,p_status,p_message);
      insert into public.admin_audit_log (admin_email, action, entity_type, entity_id, details)
      values (p_actor, 'update_sighting_status', 'sighting', p_id::text,
              jsonb_build_object('fields', array['status'], 'status', p_status, 'previous_status', previous_status,'observer_mail',delivery));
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
                            'activity', summary,'observerMail',delivery);
end;
$$;
revoke all on function public.ffwg_review_sighting(uuid,text,text,text,text,text) from public, anon, authenticated;
grant execute on function public.ffwg_review_sighting(uuid,text,text,text,text,text) to service_role;
