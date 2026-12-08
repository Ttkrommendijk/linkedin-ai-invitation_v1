create schema lef_mcp_private;
revoke all on schema lef_mcp_private from public, anon, authenticated;
grant usage on schema lef_mcp_private to service_role;

create table lef_mcp_private.batch_receipts (
  owner_user_id uuid not null references auth.users(id) on delete cascade,
  operation text not null check (operation in ('create_project_action', 'update_project_action', 'update_reminder')),
  item_key uuid not null,
  input_digest bytea not null,
  resource_id uuid not null,
  outcome jsonb not null,
  committed_at timestamptz not null default clock_timestamp(),
  primary key (owner_user_id, operation, item_key)
);
alter table lef_mcp_private.batch_receipts enable row level security;
revoke all on lef_mcp_private.batch_receipts from public, anon, authenticated;
grant select, insert on lef_mcp_private.batch_receipts to service_role;

create function lef_mcp_private.batch_failure(code text, retryable boolean default false)
returns jsonb language sql immutable set search_path = '' as $$
  select jsonb_build_object('status', 'failed', 'code', code, 'retryable', retryable)
$$;

-- Atomically write the existing Reminder update and its existing audit event.
-- A null version selects the legacy single-tool behavior; a batch always supplies a version.
create function lef_mcp_private.update_reminder_with_event(
  p_owner uuid, p_target uuid, p_data jsonb, p_fields text[], p_version timestamptz
)
returns jsonb language plpgsql security invoker set search_path = ''
set lock_timeout = '750ms' as $$
declare
  current_reminder public.crm_reminders;
  patch public.crm_reminders;
begin
  select * into current_reminder from public.crm_reminders
  where id = p_target and owner_user_id = p_owner for update;
  if not found then
    return jsonb_build_object('code', 'not_found_or_forbidden', 'message', 'reminder was not found');
  end if;
  if p_version is not null and current_reminder.updated_at is distinct from p_version then
    return jsonb_build_object('code', 'stale_revision');
  end if;
  if p_version is not null and p_data ?| array['title','details','due_at','due_on'] and (
    current_reminder.context ? 'project_action_id' or exists (
      select 1 from public.project_actions a where a.reminder_id = p_target and a.owner_user_id = p_owner
    )
  ) then
    return jsonb_build_object('code', 'source_owned');
  end if;

  patch := jsonb_populate_record(current_reminder, p_data);
  if p_data ? 'contact_id' then
    perform 1 from public.linkedin_invitations where id = patch.contact_id and uuid = p_owner for share;
    if not found then
      return jsonb_build_object('code', 'not_found_or_forbidden', 'message', 'contact_id is not available to this user');
    end if;
  end if;
  if p_data ? 'company_id' then
    perform 1 from public.company where company_id = patch.company_id and owner_user_id = p_owner for share;
    if not found then
      perform 1 from public.linkedin_invitations where company_id = patch.company_id and uuid = p_owner limit 1 for share;
      if not found then
        return jsonb_build_object('code', 'not_found_or_forbidden', 'message', 'company_id is not owned by or linked to this user');
      end if;
    end if;
  end if;
  if p_data ? 'deal_id' then
    perform 1 from public.deal where deal_id = patch.deal_id for share;
    if not found then
      return jsonb_build_object('code', 'not_found_or_forbidden', 'message', 'deal_id was not found');
    end if;
    perform 1 from public.deal d join public.linkedin_invitations c on c.id = d.main_contact_id
      where d.deal_id = patch.deal_id and c.uuid = p_owner for share of c;
    if not found then
      perform 1 from public.deal_person dp join public.linkedin_invitations c on c.id = dp.person_id
        where dp.deal_id = patch.deal_id and c.uuid = p_owner limit 1 for share of dp, c;
      if not found then
        return jsonb_build_object('code', 'not_found_or_forbidden', 'message', 'deal_id is not linked to one of this user''s contacts');
      end if;
    end if;
  end if;

  update public.crm_reminders
  set title = patch.title, details = patch.details, due_at = patch.due_at, due_on = patch.due_on,
      next_review_at = patch.next_review_at, priority_override = patch.priority_override,
      contact_id = patch.contact_id, company_id = patch.company_id, deal_id = patch.deal_id
  where id = p_target and owner_user_id = p_owner returning * into current_reminder;
  insert into public.crm_reminder_events (reminder_id, owner_user_id, event_type, event_data)
  values (p_target, p_owner, 'updated', jsonb_build_object('updated_fields', p_fields));
  return jsonb_build_object('reminder', to_jsonb(current_reminder), 'updated_fields', p_fields);
end $$;

create function public.lef_update_reminder_with_event(
  p_owner uuid, p_target uuid, p_data jsonb, p_fields text[]
)
returns jsonb language sql security invoker set search_path = '' as $$
  select lef_mcp_private.update_reminder_with_event(p_owner, p_target, p_data, p_fields, null)
$$;

create function lef_mcp_private.apply_project_action(
  p_owner uuid, p_target uuid, p_version timestamptz, p_data jsonb
)
returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  current_action public.project_actions;
  patch public.project_actions;
  source_project uuid;
  target_project uuid;
  has_publication boolean := false;
  marketing_project constant uuid := 'd85ac729-0853-4da1-8070-53b3e8d9fe01';
begin
  if p_target is not null then
    select project_id into source_project from public.project_actions
    where id = p_target and owner_user_id = p_owner;
    if not found then return lef_mcp_private.batch_failure('not_found_or_forbidden'); end if;
  end if;

  target_project := coalesce((p_data->>'project_id')::uuid, source_project);
  -- Project demotion locks the parent before updating actions. Follow that order here too.
  perform 1 from public.project_items
  where id in (source_project, target_project) and owner_user_id = p_owner order by id for share;
  if not exists (select 1 from public.project_items
      where id = target_project and owner_user_id = p_owner and kind = 'project') then
    return lef_mcp_private.batch_failure('not_found_or_forbidden');
  end if;

  if p_target is not null then
    select * into current_action from public.project_actions
    where id = p_target and owner_user_id = p_owner for update;
    if not found then return lef_mcp_private.batch_failure('not_found_or_forbidden'); end if;
    if current_action.updated_at is distinct from p_version then
      return lef_mcp_private.batch_failure('stale_revision');
    end if;
    if to_regclass('public.social_publications') is not null then
      execute 'select exists (select 1 from public.social_publications where action_id = $1 and state <> ''superseded'')'
      into has_publication using p_target;
    end if;
  end if;

  patch := jsonb_populate_record(current_action, p_data);
  -- In production, the legacy details marker and due time can authorize provider dispatch.
  if strpos(coalesce(patch.details, ''), 'PUBLICATION APPROVAL JSON') > 0
     or strpos(coalesce(current_action.details, ''), 'PUBLICATION APPROVAL JSON') > 0
     or has_publication
     or (p_target is not null and patch.project_id is distinct from current_action.project_id
       and marketing_project in (patch.project_id, current_action.project_id)) then
    return lef_mcp_private.batch_failure('publication_workflow_required');
  end if;

  if p_target is null then
    insert into public.project_actions (owner_user_id, project_id, title, details, due_at, due_on)
    values (p_owner, patch.project_id, patch.title, patch.details, patch.due_at, patch.due_on)
    returning * into current_action;
    return jsonb_build_object('status', 'applied', 'resource_id', current_action.id,
      'resource_version', current_action.updated_at, 'reminder_created', current_action.reminder_id is not null);
  end if;

  update public.project_actions
  set project_id = patch.project_id, title = patch.title, details = patch.details,
      status = patch.status, due_at = patch.due_at, due_on = patch.due_on
  where id = p_target and owner_user_id = p_owner returning * into current_action;
  return jsonb_build_object('status', 'applied', 'resource_id', current_action.id,
    'resource_version', current_action.updated_at, 'reminder_linked', current_action.reminder_id is not null);
end $$;

create function public.lef_apply_batch_item(
  p_owner uuid, p_operation text, p_item_key uuid, p_target uuid, p_version timestamptz, p_data jsonb
)
returns jsonb language plpgsql security invoker set search_path = ''
set timezone = 'UTC' set lock_timeout = '750ms' as $$
declare
  digest bytea;
  receipt lef_mcp_private.batch_receipts;
  outcome jsonb;
  fields text[];
  resource_id uuid;
begin
  if p_owner is null or p_item_key is null or p_operation is null
     or p_operation not in ('create_project_action', 'update_project_action', 'update_reminder')
     or jsonb_typeof(p_data) is distinct from 'object' or p_data = '{}'::jsonb
     or (p_operation = 'create_project_action' and (p_target is not null or p_version is not null))
     or (p_operation <> 'create_project_action' and (p_target is null or p_version is null)) then
    return lef_mcp_private.batch_failure('invalid_item');
  end if;

  -- This owner lock serializes receipt lookups and insertion across every Edge worker.
  if not pg_try_advisory_xact_lock(hashtextextended(p_owner::text, 35001)) then
    return lef_mcp_private.batch_failure('busy', true);
  end if;
  digest := sha256(convert_to(jsonb_build_array(1, p_target, p_version, p_data)::text, 'UTF8'));
  select * into receipt from lef_mcp_private.batch_receipts
  where owner_user_id = p_owner and operation = p_operation and item_key = p_item_key;
  if found then
    if receipt.input_digest <> digest then return lef_mcp_private.batch_failure('idempotency_conflict'); end if;
    if receipt.committed_at < clock_timestamp() - interval '30 days' then
      return lef_mcp_private.batch_failure('replay_expired');
    end if;
    if p_operation = 'update_reminder' then
      perform 1 from public.crm_reminders where id = receipt.resource_id and owner_user_id = p_owner;
    else
      perform 1 from public.project_actions where id = receipt.resource_id and owner_user_id = p_owner;
    end if;
    if not found then return lef_mcp_private.batch_failure('not_found_or_forbidden'); end if;
    return receipt.outcome || jsonb_build_object('status', 'replayed');
  end if;

  if p_operation = 'update_reminder' then
    fields := array(select name from unnest(array['title','details','due_at','due_on','next_review_at',
      'priority_override','contact_id','company_id','deal_id']) as fields(name) where p_data ? name);
    outcome := lef_mcp_private.update_reminder_with_event(p_owner, p_target, p_data, fields, p_version);
    if outcome ? 'code' then return lef_mcp_private.batch_failure(outcome->>'code'); end if;
    outcome := jsonb_build_object('status', 'applied', 'resource_id', p_target,
      'resource_version', outcome->'reminder'->'updated_at', 'updated_fields', fields);
  else
    outcome := lef_mcp_private.apply_project_action(p_owner, p_target, p_version, p_data);
    if outcome->>'status' = 'failed' then return outcome; end if;
  end if;

  resource_id := (outcome->>'resource_id')::uuid;
  insert into lef_mcp_private.batch_receipts (owner_user_id, operation, item_key, input_digest, resource_id, outcome)
  values (p_owner, p_operation, p_item_key, digest, resource_id, outcome);
  return outcome;
end $$;

revoke all on function lef_mcp_private.batch_failure(text, boolean),
  lef_mcp_private.update_reminder_with_event(uuid, uuid, jsonb, text[], timestamptz),
  lef_mcp_private.apply_project_action(uuid, uuid, timestamptz, jsonb),
  public.lef_update_reminder_with_event(uuid, uuid, jsonb, text[]),
  public.lef_apply_batch_item(uuid, text, uuid, uuid, timestamptz, jsonb)
from public, anon, authenticated;
grant execute on function lef_mcp_private.batch_failure(text, boolean),
  lef_mcp_private.update_reminder_with_event(uuid, uuid, jsonb, text[], timestamptz),
  lef_mcp_private.apply_project_action(uuid, uuid, timestamptz, jsonb),
  public.lef_update_reminder_with_event(uuid, uuid, jsonb, text[]),
  public.lef_apply_batch_item(uuid, text, uuid, uuid, timestamptz, jsonb)
to service_role;
