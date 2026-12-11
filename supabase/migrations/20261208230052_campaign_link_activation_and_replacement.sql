-- Projects verifies the Campaign destination from the immutable link revision.
grant select (revision) on lef_attribution.short_link to service_role;
grant select (owner_id, link_id, revision, destination) on lef_attribution.link_revision to service_role;

create function public.lef_project_replace_campaign_link(
  p_owner uuid, p_action uuid, p_placement text, p_expected_updated_at timestamptz, p_original_url text
) returns jsonb language plpgsql security invoker set search_path = ''
set timezone = 'UTC' set lock_timeout = '750ms' as $$
declare
  action_row public.project_actions%rowtype;
  link record;
  parts text[];
  before_url text;
  after_url text;
  body text;
  revised text;
  updated timestamptz;
begin
  if p_owner is null or p_action is null or p_expected_updated_at is null
    or p_placement is null or length(p_placement) > 60 or p_placement !~ '^[a-z0-9]+(_[a-z0-9]+)*$'
    or p_original_url is null or length(p_original_url) > 1800
    or p_original_url !~ '^https://[^[:space:]]+$' then
    return jsonb_build_object('outcome', 'invalid_draft_reference');
  end if;

  -- The publication approval insert takes a share lock on the same action.
  select * into action_row from public.project_actions
  where id = p_action and owner_user_id = p_owner for update;
  if not found then return jsonb_build_object('outcome', 'not_found_or_forbidden'); end if;
  body := coalesce(action_row.details, '');
  if action_row.status <> 'open'
    or strpos(body, 'PUBLICATION APPROVAL JSON') > 0
    or body ~* E'(^|\\n)[[:blank:]]*Publication( status)?:[[:blank:]]*(published|scheduled|submitting)([[:space:][:punct:]]|$)'
    or exists (select 1 from public.social_publications where action_id = p_action and state <> 'superseded') then
    return jsonb_build_object('outcome', 'publication_locked');
  end if;

  select l.id, l.revision, 'https://lef.tec.br/go/' || l.code as short_url,
    l.active and (l.expires_at is null or l.expires_at > now()) as link_active, r.destination
  into link
  from lef_attribution.action_link a
  join lef_attribution.short_link l on (l.owner_id, l.id) = (a.owner_id, a.link_id)
  join lef_attribution.link_revision r on (r.owner_id, r.link_id, r.revision) = (l.owner_id, l.id, l.revision)
  where a.owner_id = p_owner and a.action_id = p_action and a.placement = p_placement;
  if not found then return jsonb_build_object('outcome', 'link_not_attached'); end if;
  if link.destination is distinct from p_original_url then
    return jsonb_build_object('outcome', 'destination_mismatch');
  end if;

  if action_row.updated_at is distinct from p_expected_updated_at then
    if exists (
      select 1 from public.project_events
      where owner_user_id = p_owner and project_item_id = action_row.project_id
        and payload @> jsonb_build_object(
          'operation', 'campaign_link_replaced', 'action_id', p_action, 'placement', p_placement,
          'link_id', link.id, 'link_revision', link.revision, 'previous_url', p_original_url,
          'prior_updated_at', p_expected_updated_at, 'updated_at', action_row.updated_at
        )
    ) then
      return jsonb_build_object('outcome', 'already_replaced', 'action_id', p_action, 'short_url', link.short_url,
        'link_active', link.link_active, 'updated_at', action_row.updated_at, 'content_review_required', true);
    end if;
    return jsonb_build_object('outcome', 'stale_draft');
  end if;

  parts := string_to_array(body, p_original_url);
  if cardinality(parts) <> 2 then return jsonb_build_object('outcome', 'url_not_unique'); end if;
  before_url := parts[1];
  after_url := parts[2];
  -- Match an entire URL, including links at the end of a sentence or in Markdown.
  if (before_url <> '' and right(before_url, 1) !~ '[[:space:]]'
       and right(before_url, 1) not in ('(', '[', '{', '<', '"', ''''))
    or (after_url <> '' and left(after_url, 1) !~ '[[:space:]]'
       and left(after_url, 1) not in (')', ']', '}', '>', '"', '''')
       and after_url !~ E'^[.,;!?]([[:space:])\\]}>"'']|$)') then
    return jsonb_build_object('outcome', 'url_not_exact');
  end if;

  revised := before_url || link.short_url || after_url;
  if revised ~* E'(^|\\n)Content status:' then
    revised := regexp_replace(revised, E'(^|\\n)Content status:[^\\r\\n]*',
      E'\\1Content status: Needs review', 'gi');
  else
    revised := E'Content status: Needs review\n\n' || revised;
  end if;
  revised := regexp_replace(revised, E'(^|\\n)APPROVED CONTENT([[:blank:]]*)(\\r?\\n|$)',
    E'\\1CONTENT FOR REVIEW\\2\\3', 'gi');

  if length(revised) > 10000 then return jsonb_build_object('outcome', 'draft_too_long'); end if;
  update public.project_actions set details = revised
  where id = p_action and owner_user_id = p_owner returning updated_at into updated;
  insert into public.project_events(owner_user_id, project_item_id, event_type, payload)
  values (p_owner, action_row.project_id, 'updated', jsonb_build_object(
    'operation', 'campaign_link_replaced', 'action_id', p_action, 'placement', p_placement,
    'link_id', link.id, 'link_revision', link.revision, 'previous_url', p_original_url,
    'prior_updated_at', p_expected_updated_at, 'updated_at', updated, 'prior_details', body
  ));
  return jsonb_build_object('outcome', 'replaced', 'action_id', p_action, 'short_url', link.short_url,
    'link_active', link.link_active, 'updated_at', updated, 'content_review_required', true);
end $$;

revoke all on function public.lef_project_replace_campaign_link(uuid, uuid, text, timestamptz, text)
from public, anon, authenticated;
grant execute on function public.lef_project_replace_campaign_link(uuid, uuid, text, timestamptz, text) to service_role;
