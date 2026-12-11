-- Existing campaigns retain their authorized planner until individually enabled.
alter table lef_journey.campaign add column channel_reviews boolean not null default false;
alter table lef_journey.touch
  add column channel_review boolean not null default false,
  add column after_touch uuid references lef_journey.touch,
  add column delay_minutes integer not null default 0 check (delay_minutes between 0 and 525600);
alter table lef_journey.member
  add column review_after uuid references lef_journey.touch,
  add column review_delay integer not null default 0 check (review_delay between 0 and 525600);

create index touch_dependency on lef_journey.touch(after_touch) where after_touch is not null;

drop index lef_journey.touch_open_person;
create unique index touch_open_person_channel on lef_journey.touch(person,channel)
  where state in ('queued','dispatching','uncertain');
drop index lef_journey.touch_open_campaign_channel;
create unique index touch_open_campaign_channel on lef_journey.touch(journey,channel)
  where not channel_review and state in ('queued','dispatching');

create function lef_journey.guard_open_touch() returns trigger language plpgsql as $$
begin
  if new.state not in ('queued','dispatching','uncertain') then return new; end if;
  perform pg_advisory_xact_lock(hashtext('journey-person'),hashtext(new.person::text));
  if exists(select from lef_journey.touch t where t.person=new.person and t.id<>new.id
    and t.state in ('queued','dispatching','uncertain')
    and (t.journey<>new.journey or not (new.channel_review and t.channel_review))) then
    raise exception 'Contact already has an open action';
  end if;
  return new;
end $$;
create trigger guard_open_touch before insert or update of state on lef_journey.touch
  for each row execute function lef_journey.guard_open_touch();

create function lef_journey.resolve_channel_dependency() returns trigger language plpgsql as $$
begin
  if old.state=new.state then return new; end if;
  if new.state='sent' then
    update lef_journey.touch set after_touch=null,
      earliest_send=new.sent+delay_minutes*interval '1 minute',
      due=new.sent+delay_minutes*interval '1 minute'
      where after_touch=new.id and state='queued';
    update lef_journey.member set due=new.sent+review_delay*interval '1 minute',review_after=null
      where journey=new.journey and person=new.person and review_after=new.id;
  elsif new.state='cancelled' then
    update lef_journey.touch set state='cancelled' where after_touch=new.id and state='queued';
    update lef_journey.member set review_after=null,due=now() where journey=new.journey
      and person=new.person and (review_after=new.id or (new.channel_review and review_after is null));
  end if;
  return new;
end $$;
create trigger resolve_channel_dependency after update of state on lef_journey.touch
  for each row execute function lef_journey.resolve_channel_dependency();
