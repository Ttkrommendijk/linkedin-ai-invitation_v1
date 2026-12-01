create function public.crm_attach_person_profile(p_id uuid,p_url text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  actor uuid := auth.uid();
  current_url text;
  slug text;
  conflict_id uuid;
begin
  if actor is null or p_url is null or length(p_url)>2000 or p_url !~ '^https://www[.]linkedin[.]com/in/([A-Za-z0-9_-]|%[A-Fa-f0-9]{2})+/$' then
    raise exception 'Enter a LinkedIn person profile URL.';
  end if;
  slug := lower(split_part(p_url,'/',5));
  perform pg_advisory_xact_lock(hashtextextended('linkedin-profile/'||slug,0));
  select linkedin_url into current_url from public.linkedin_invitations where uuid=actor and id=p_id for update;
  if not found then raise exception 'Person not found.'; end if;
  if current_url=p_url then return jsonb_build_object('id',p_id); end if;
  if nullif(btrim(current_url),'') is not null then raise exception 'This person already has a LinkedIn profile. Reopen their details.'; end if;
  select id into conflict_id from public.linkedin_invitations
    where id<>p_id and lower(substring(btrim(linkedin_url) from '(?i)^https?://(?:[a-z]+[.])?linkedin[.]com/in/([^/?#]+)'))=slug
    order by (uuid=actor) desc nulls last limit 1;
  if found then
    if exists(select from public.linkedin_invitations where id=conflict_id and uuid=actor) then
      return jsonb_build_object('conflict_id',conflict_id);
    end if;
    raise exception 'That LinkedIn profile is already in use.';
  end if;
  update public.linkedin_invitations set linkedin_url=p_url,updated_at=now() where id=p_id and uuid=actor;
  return jsonb_build_object('id',p_id);
exception when unique_violation then raise exception 'That LinkedIn profile is already in use.';
end $$;
revoke all on function public.crm_attach_person_profile(uuid,text) from public,anon;
grant execute on function public.crm_attach_person_profile(uuid,text) to authenticated;
