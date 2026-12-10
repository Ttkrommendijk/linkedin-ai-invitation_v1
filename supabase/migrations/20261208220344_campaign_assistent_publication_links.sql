create table lef_attribution.action_link (
  owner_id uuid not null,
  action_id uuid not null,
  placement text not null check (length(placement) <= 60 and placement ~ '^[a-z0-9]+(_[a-z0-9]+)*$'),
  link_id uuid not null,
  request_hash text not null check (request_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  primary key (owner_id, action_id, placement),
  unique (owner_id, link_id),
  foreign key (action_id, owner_id) references public.project_actions(id, owner_user_id) on delete cascade,
  foreign key (owner_id, link_id) references lef_attribution.short_link(owner_id, id)
);
create index action_link_action_owner on lef_attribution.action_link(action_id, owner_id);
revoke all on lef_attribution.action_link from public, anon, authenticated;
alter table lef_attribution.action_link enable row level security;
grant select, insert on lef_attribution.action_link to lef_campaign_runtime;
create policy action_link_owner on lef_attribution.action_link to lef_campaign_runtime
  using (owner_id = nullif(current_setting('lef_attribution.owner_id', true), '')::uuid)
  with check (owner_id = nullif(current_setting('lef_attribution.owner_id', true), '')::uuid);

-- Campaign can validate an action reference without receiving its draft, reminders or approval state.
grant select(id, owner_user_id, status) on public.project_actions to lef_campaign_runtime;
create policy campaign_read_linkable_action on public.project_actions for select to lef_campaign_runtime
  using (owner_user_id = nullif(current_setting('lef_attribution.owner_id', true), '')::uuid);

grant usage on schema lef_attribution to service_role;
grant select (owner_id, action_id, placement, link_id) on lef_attribution.action_link to service_role;
grant select (owner_id, id, code, active, expires_at) on lef_attribution.short_link to service_role;

-- Only the authenticated Projects Edge Function calls this service-role RPC.
-- Keep the editor and approval trigger in Projects, and bind writes to the exact reviewed draft.
create function public.lef_project_insert_campaign_link(
  p_owner uuid, p_action uuid, p_placement text, p_expected_updated_at timestamptz
) returns jsonb language plpgsql set search_path = '' as $$
declare
  action_row public.project_actions%rowtype;
  link_url text;
  link_active boolean;
  placeholder text;
  body text;
  updated timestamptz;
begin
  if p_owner is null or p_action is null or p_expected_updated_at is null
    or p_placement is null or length(p_placement) > 60 or p_placement !~ '^[a-z0-9]+(_[a-z0-9]+)*$' then
    raise exception 'Invalid draft reference';
  end if;
  select * into action_row from public.project_actions
    where id=p_action and owner_user_id=p_owner for update;
  if not found then raise exception 'Project action was not found'; end if;
  if action_row.status <> 'open' then raise exception 'The publication action must be open'; end if;

  select 'https://lef.tec.br/go/' || l.code, l.active and (l.expires_at is null or l.expires_at > now())
  into link_url, link_active
  from lef_attribution.action_link a join lef_attribution.short_link l on (l.owner_id,l.id)=(a.owner_id,a.link_id)
  where a.owner_id=p_owner and a.action_id=p_action and a.placement=p_placement;
  if not found then raise exception 'No Campaign link is attached to that placement'; end if;

  body := coalesce(action_row.details, '');
  if strpos(body, 'PUBLICATION APPROVAL JSON') > 0 or exists (
    select 1 from public.social_publications where action_id=p_action and state<>'superseded'
  ) then
    raise exception 'This action has a publication approval. Use the existing approval workflow for revisions.';
  end if;

  placeholder := case when p_placement='primary' then '{{campaign_link}}'
    else '{{campaign_link:' || p_placement || '}}' end;
  if strpos(body, placeholder)=0
    and body ~ ('(^|[^[:alnum:]/.-])' || replace(link_url, '.', E'\\.') || '([^[:alnum:]-]|$)') then
    return jsonb_build_object('action_id',p_action,'short_url',link_url,'link_active',link_active,
      'updated_at',action_row.updated_at,'outcome','already_in_draft');
  end if;
  if action_row.updated_at is distinct from p_expected_updated_at then
    raise exception 'The draft changed. Review the current version before inserting the link.';
  end if;
  if length(body)-length(replace(body, placeholder, ''))<>length(placeholder) then
    raise exception 'Put the placement placeholder exactly once in the draft';
  end if;
  body := replace(body, placeholder, link_url);
  if length(body)>10000 then raise exception 'The resulting draft exceeds the project action limit'; end if;

  update public.project_actions set details=body
    where id=p_action and owner_user_id=p_owner returning updated_at into updated;
  insert into public.project_events(owner_user_id,project_item_id,event_type,payload)
    values(p_owner,action_row.project_id,'updated',
      jsonb_build_object('operation','campaign_link_inserted','action_id',p_action,'placement',p_placement));
  return jsonb_build_object('action_id',p_action,'short_url',link_url,'link_active',link_active,
    'updated_at',updated,'outcome','inserted');
end $$;
revoke all on function public.lef_project_insert_campaign_link(uuid,uuid,text,timestamptz) from public,anon,authenticated;
grant execute on function public.lef_project_insert_campaign_link(uuid,uuid,text,timestamptz) to service_role;
