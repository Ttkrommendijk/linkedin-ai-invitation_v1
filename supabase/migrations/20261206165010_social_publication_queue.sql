-- Owner approval creates an immutable revision. Provider state is writable only by the dispatcher.
create table public.social_publications (
  id uuid primary key default gen_random_uuid(),
  action_id uuid not null references public.project_actions(id) on delete restrict,
  approved_by uuid not null references auth.users(id),
  approved_at timestamptz not null default now(),
  scheduled_at timestamptz not null,
  destination text not null check (destination in ('linkedin:personal:krommendijk','linkedin:organization:140894064','youtube:@lefbrasil','instagram:lef_brasil')),
  format text not null check (format in ('text','document','video','photo')),
  caption text not null check (length(trim(caption)) > 0),
  media_url text,
  link_url text check (link_url is null or link_url ~ '^https://'),
  state text not null default 'ready' check (state in ('ready','submitting','scheduled','needs_attention','published','superseded')),
  job_id text,
  live_url text,
  check (format = 'text' or (media_url is not null and media_url ~ '^https://')),
  check (state <> 'scheduled' or job_id is not null),
  check (state <> 'published' or live_url ~ '^https://' and live_url is not null)
);
create unique index social_publications_current on public.social_publications(action_id,destination) where state <> 'superseded';
alter table public.social_publications enable row level security;
revoke all on public.social_publications from public, anon, authenticated;
grant select,insert (action_id,approved_by,scheduled_at,destination,format,caption,media_url,link_url)
on public.social_publications to authenticated;
create policy social_publications_read on public.social_publications for select to authenticated using (approved_by=(select auth.uid()));
create policy social_publications_approve on public.social_publications for insert to authenticated with check (approved_by=(select auth.uid()));

create function public.guard_social_publication() returns trigger language plpgsql set search_path='' as $$
declare a public.project_actions%rowtype;
begin
  if tg_op='INSERT' then
    select * into strict a from public.project_actions where id=new.action_id for share;
    if a.owner_user_id<>new.approved_by or a.project_id<>'d85ac729-0853-4da1-8070-53b3e8d9fe01'
      or a.status<>'open' or a.due_at is distinct from new.scheduled_at or new.scheduled_at<=now()
      or new.state<>'ready' then
      raise exception 'Approval requires an open owned social action with a matching future publication time';
    end if;
    return new;
  end if;
  if tg_op='DELETE' then raise exception 'Approved publication records are retained'; end if;
  if (to_jsonb(new)-array['state','job_id','live_url']) is distinct from
     (to_jsonb(old)-array['state','job_id','live_url']) then
    raise exception 'Approved publication content is immutable';
  end if;
  return new;
end $$;
create trigger guard_social_publication before insert or update or delete on public.social_publications
for each row execute function public.guard_social_publication();
