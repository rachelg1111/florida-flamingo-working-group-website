-- Only completed website records and their follow-ups enter the team inbox.
-- Dashboard visibility and mailbox delivery have separate controls.
alter table public.ffwg_mail_settings add column team_enabled_at timestamptz;
alter table public.ffwg_observer_mail
  add column followup_hash text unique,
  add column followup_expires_at timestamptz;

create table public.ffwg_followups (
  id uuid primary key default gen_random_uuid(),
  sighting_id uuid not null references public.sightings(id) on delete cascade,
  mail_id uuid not null unique references public.ffwg_observer_mail(id) on delete cascade,
  request_id uuid not null,
  submitted_at timestamptz not null default now(),
  message text not null check (length(message)<=5000),
  photos jsonb not null default '[]'::jsonb check (jsonb_typeof(photos)='array' and jsonb_array_length(photos)<=3),
  check (length(btrim(message))>0 or jsonb_array_length(photos)>0)
);
create index ffwg_followups_by_sighting on public.ffwg_followups(sighting_id,submitted_at desc);
create table public.ffwg_team_alerts (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('sighting','inquiry','followup')),
  sighting_id uuid references public.sightings(id) on delete cascade,
  inquiry_id uuid unique references public.contact_inquiries(id) on delete cascade,
  followup_id uuid unique references public.ffwg_followups(id) on delete cascade,
  created_at timestamptz not null default now(),
  state text not null default 'pending' check (state in ('pending','sending','check','sent')),
  claimed_at timestamptz, sent_at timestamptz, delivery_id text unique,
  check ((kind='inquiry')=(inquiry_id is not null) and (kind<>'inquiry')=(sighting_id is not null)
     and (kind='followup')=(followup_id is not null))
);
create unique index ffwg_one_sighting_alert on public.ffwg_team_alerts(sighting_id) where kind='sighting';
create index ffwg_team_alerts_recent on public.ffwg_team_alerts(created_at desc);
create index ffwg_team_alerts_by_sighting on public.ffwg_team_alerts(sighting_id);
create table public.ffwg_team_reads (
  user_id uuid not null references auth.users(id) on delete cascade,
  alert_id uuid not null references public.ffwg_team_alerts(id) on delete cascade,
  read_at timestamptz not null default now(),
  primary key(user_id,alert_id)
);
create index ffwg_team_reads_alert on public.ffwg_team_reads(alert_id);
alter table public.ffwg_followups enable row level security;
alter table public.ffwg_team_alerts enable row level security;
alter table public.ffwg_team_reads enable row level security;
revoke all on public.ffwg_followups,public.ffwg_team_alerts,public.ffwg_team_reads
  from public,anon,authenticated,service_role;
grant select,insert on public.ffwg_followups,public.ffwg_team_alerts,public.ffwg_team_reads to service_role;

create function ffwg_private.alert_on_inquiry() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  insert into public.ffwg_team_alerts(kind,inquiry_id) values ('inquiry',new.id);
  return new;
end $$;
revoke all on function ffwg_private.alert_on_inquiry() from public,anon,authenticated;
create trigger ffwg_alert_on_inquiry after insert on public.contact_inquiries
  for each row execute function ffwg_private.alert_on_inquiry();

-- Called once after the final photo succeeds, even when no email was provided.
create function public.ffwg_complete_sighting(p_id uuid) returns text
language plpgsql security invoker set search_path='' as $$
begin
  insert into public.ffwg_team_alerts(kind,sighting_id)
    select 'sighting',s.id from public.sightings s where s.id=p_id and s.source='website'
    on conflict do nothing;
  if not found then return 'skipped'; end if;
  return public.ffwg_queue_observer_mail(p_id,'submitted');
end $$;
revoke all on function public.ffwg_complete_sighting(uuid) from public,anon,authenticated;
grant execute on function public.ffwg_complete_sighting(uuid) to service_role;

-- The handler supplies the signed-in subject and email. Nothing here uses
-- a user-supplied recipient or accepts the read state of another member.
create function public.ffwg_team_inbox(p_user uuid,p_actor text,p_find uuid default null,p_read uuid default null)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  member_role text;
  result jsonb;
begin
  select role into member_role from public.admin_allowlist
    where active and email=p_actor and (role<>'owner' or owner_user_id=p_user);
  if not found or p_user is null then raise insufficient_privilege; end if;
  if p_read is not null then
    insert into public.ffwg_team_reads(user_id,alert_id)
      select p_user,id from public.ffwg_team_alerts where id=p_read on conflict do nothing;
  end if;
  with items as (
    select a.id,a.kind,a.created_at,a.sighting_id,a.inquiry_id,a.followup_id,
      r.read_at, case when a.kind='inquiry'
        then replace(public.ffwg_report_reference(c.submitted_at,c.reference_no),'FFWG-','FFWG-C-')
        else public.ffwg_report_reference(s.submitted_at,s.reference_no) end as reference
    from public.ffwg_team_alerts a
      left join public.ffwg_team_reads r on r.alert_id=a.id and r.user_id=p_user
      left join public.sightings s on s.id=a.sighting_id
      left join public.contact_inquiries c on c.id=a.inquiry_id
  ), page as (
    select * from items where p_find is null or id=p_find
    order by (read_at is null) desc,created_at desc,id limit 60
  )
  select jsonb_build_object('unread',(select count(*) from items where read_at is null),
    'rows',coalesce((select jsonb_agg(to_jsonb(page) order by (read_at is null) desc,created_at desc,id) from page),'[]'::jsonb))
    into result;
  return result;
end $$;
revoke all on function public.ffwg_team_inbox(uuid,text,uuid,uuid) from public,anon,authenticated;
grant execute on function public.ffwg_team_inbox(uuid,text,uuid,uuid) to service_role;

-- Authorize one append per email. Opening the form or a link scanner cannot
-- consume the link. The browser cannot read back a sighting, or choose its ID.
create function public.ffwg_followup_status(p_hash text,p_request uuid)
returns text language sql stable security invoker set search_path='' as $$
  select coalesce((
    select case when f.request_id=p_request then 'saved' when f.id is null then 'ready' else 'closed' end
    from public.ffwg_observer_mail m
    left join public.ffwg_followups f on f.mail_id=m.id
    where m.followup_hash=p_hash and m.followup_expires_at>now() and m.state in ('sending','sent','check')
  ),'closed');
$$;

create function public.ffwg_save_followup(p_hash text,p_request uuid,p_message text,p_photos jsonb)
returns text language plpgsql security invoker set search_path='' as $$
declare
  original record;
  previous uuid;
  item uuid;
begin
  select id,sighting_id into original from public.ffwg_observer_mail
    where followup_hash=p_hash and followup_expires_at>now() and state in ('sending','sent','check') for update;
  if not found then return 'closed'; end if;
  select request_id into previous from public.ffwg_followups where mail_id=original.id;
  if found then return case when previous=p_request then 'saved' else 'closed' end; end if;
  if p_request is null or p_message is null or p_photos is null
    or exists(select from jsonb_array_elements(p_photos) f where coalesce(f->>'storage_path','')
       !~ ('^followups/' || p_request::text || '/[a-f0-9-]{36}[.](jpg|png|webp|heic|heif)$'))
    then raise invalid_parameter_value; end if;
  insert into public.ffwg_followups(sighting_id,mail_id,request_id,message,photos)
    values(original.sighting_id,original.id,p_request,btrim(p_message),p_photos) returning id into item;
  insert into public.ffwg_team_alerts(kind,sighting_id,followup_id)
    values('followup',original.sighting_id,item);
  return 'created';
end $$;
revoke all on function public.ffwg_followup_status(text,uuid),public.ffwg_save_followup(text,uuid,text,jsonb)
  from public,anon,authenticated;
grant execute on function public.ffwg_followup_status(text,uuid),public.ffwg_save_followup(text,uuid,text,jsonb) to service_role;

create or replace function public.ffwg_observer_template(p_event text, p_reference text, p_message text default null)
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
      copy := 'We received your report and will review it. You can add photos or details directly to your report using the button below.';
    when 'reviewing' then
      heading := 'We’re reviewing your report';
      subject_line := 'Your flamingo sighting is under review';
      copy := 'A member of the Florida Flamingo Working Group is reviewing your sighting. We’ll be in touch if we need more information.';
    when 'verified' then
      heading := 'Your sighting is verified!';
      subject_line := 'We verified your flamingo sighting';
      copy := 'Congratulations! We verified your flamingo sighting. Your report helps us understand where flamingos spend time in Florida.';
      extra := '<p style="margin:22px 0"><a href="https://floridaflamingowg.org/sightings-map/" style="display:inline-block;color:#294d46;font-weight:bold">View the sightings map</a></p><p style="font-size:14px;color:#526665">The public map shows approximate locations to protect the birds.</p>';
    when 'unverified' then
      heading := 'An update on your report';
      subject_line := 'An update on your flamingo sighting';
      copy := 'Thank you for sharing your sighting. We couldn’t verify it with the information available. If you have another photo or remember more details, please add them to your report so we can take another look.';
    when 'needs_info' then
      heading := 'Can you tell us a little more?';
      subject_line := 'A question about your flamingo sighting';
      copy := 'A few more details would help us review your sighting. Please add a photo or tell us what you noticed about the birds, such as their bills, legs or markings.';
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
    '<p style="margin:18px 0 10px"><a href="https://floridaflamingowg.org/follow-up/#preview" style="display:inline-block;background:#102e35;color:#fff;text-decoration:none;font-weight:bold;padding:12px 18px;border-radius:7px">Add details or photos</a></p>' ||
    '<div style="font-size:14px;color:#526665">This private link works once for 30 days. No sign-in is needed. Please keep the link private.</div>' ||
    '<p style="margin:22px 0 0">With thanks,<br><strong>Florida Flamingo Working Group</strong></p></div>' ||
    '<div style="background:#f7f5ef;padding:14px 22px;font-size:13px;color:#526665">Use the button above to reach our review team. For other questions, <a href="https://floridaflamingowg.org/contact-us/" style="color:#294d46">contact us</a>.</div></div>';
  return jsonb_build_object('event',p_event,'sender',sender,'subject',subject_line || ' · ' || p_reference,'html',html);
end $$;
revoke all on function public.ffwg_observer_template(text,text,text) from public,anon,authenticated;
grant execute on function public.ffwg_observer_template(text,text,text) to service_role;

create or replace function public.ffwg_claim_observer_mail()
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  job record;
  token text;
  rendered jsonb;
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
  -- The link is minted at pickup, never on preview. Keep only its digest.
  token := replace(gen_random_uuid()::text||gen_random_uuid()::text,'-','');
  update public.ffwg_observer_mail set state='sending',claimed_at=now(),
    followup_hash=encode(sha256(convert_to(token,'UTF8')),'hex'),
    followup_expires_at=now()+interval '30 days' where id=job.id;
  rendered := public.ffwg_observer_template(job.event,job.ref,job.message);
  return rendered || jsonb_build_object('id',job.id,'recipient',job.observer_email,
    'html',replace(rendered->>'html','href="https://floridaflamingowg.org/follow-up/#preview"',
       'href="https://floridaflamingowg.org/follow-up/#'||token||'"'));
end $$;
revoke all on function public.ffwg_claim_observer_mail() from public,anon,authenticated,service_role;

-- Alerts contain no observer data or private follow-up URLs. Only the
-- operator's delivery job can claim an envelope and see the BCC list.
create function public.ffwg_team_template(p_kind text,p_id uuid)
returns jsonb language plpgsql immutable security invoker set search_path='' as $$
declare
  title text;
  sender constant text := 'floridaflamingoworkinggroup@gmail.com';
  link text := 'https://floridaflamingowg.org/admin?alert='||p_id::text;
begin
  case p_kind
    when 'sighting' then title := 'New flamingo sighting';
    when 'inquiry' then title := 'New website inquiry';
    when 'followup' then title := 'New observer follow-up';
    else raise invalid_parameter_value;
  end case;
  return jsonb_build_object('sender',sender,'subject','FFWG · '||title,
    'html','<div style="max-width:540px;margin:auto;font:16px/1.5 Arial,sans-serif;color:#183a3e;border:1px solid #d6dcd6;border-top:6px solid #f79781;border-radius:10px;overflow:hidden">' ||
       '<div style="background:#102e35;color:white;padding:18px 22px;font:21px Georgia,serif">Florida Flamingo Working Group</div>' ||
       '<div style="padding:22px"><h1 style="font:normal 27px Georgia,serif;margin:0">' || title ||
       '</h1><p>A new item is ready for the team to review. Sign in to see it in the FFWG dashboard.</p>' ||
       '<a href="'||link||'" style="display:inline-block;background:#102e35;color:#fff;text-decoration:none;font-weight:bold;padding:12px 18px;border-radius:7px">Open in dashboard</a>' ||
       '<p style="font-size:13px;color:#526665;margin:20px 0 0">Please keep observer information in the dashboard.</p></div></div>');
end $$;
create function public.ffwg_claim_team_alert()
returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  item record;
  envelope jsonb;
  recipients text[];
begin
  select a.id,a.kind into item from public.ffwg_team_alerts a
    join public.ffwg_mail_settings c on c.team_enabled_at<=a.created_at
    where a.state='pending' order by a.created_at,a.id limit 1 for update of a skip locked;
  if not found then return null; end if;
  envelope:=public.ffwg_team_template(item.kind,item.id);
  select array_agg(distinct lower(email) order by lower(email)) into recipients
    from public.admin_allowlist where active and role in ('owner','admin','reviewer')
    and lower(email)<>envelope->>'sender' and public.ffwg_mail_eligible('website',email,1);
  if recipients is null then raise exception 'No eligible team addresses'; end if;
  update public.ffwg_team_alerts set state='sending',claimed_at=now() where id=item.id;
  return envelope || jsonb_build_object('id',item.id,'kind',item.kind,'bcc',recipients);
end $$;
create function public.ffwg_finish_team_alert(p_id uuid,p_delivery_id text)
returns boolean language plpgsql security invoker set search_path='' as $$
declare
  confirmed text:=nullif(btrim(p_delivery_id),'');
begin
  update public.ffwg_team_alerts set state=case when confirmed is null then 'check' else 'sent' end,
    delivery_id=confirmed, sent_at=case when confirmed is not null then now() end
    where id=p_id and state in ('sending','check');
  return found;
end $$;
revoke all on function public.ffwg_team_template(text,uuid),public.ffwg_claim_team_alert(),
  public.ffwg_finish_team_alert(uuid,text) from public,anon,authenticated,service_role;

-- Allow reviewers to append an observer-facing note, still separate from private notes.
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
    (actor_role not in ('owner','admin','reviewer') or p_action='view' or length(p_message)>800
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
