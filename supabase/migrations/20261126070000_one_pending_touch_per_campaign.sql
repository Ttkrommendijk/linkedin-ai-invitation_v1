-- Keep actual submissions, then the earliest runnable draft. Cancel only surplus drafts.
with ranked as (
  select t.id,t.journey,t.person,t.state,t.earliest_send,row_number() over(partition by t.journey order by
    (t.state in ('dispatching','uncertain')) desc,t.due,t.id) as place
  from lef_journey.touch t where t.state in ('queued','dispatching','uncertain')
), released as (
  update lef_journey.touch t set state='cancelled' from ranked r
  where r.id=t.id and r.place>1 and t.state='queued' returning t.journey,t.person,t.earliest_send
)
update lef_journey.member m set due=coalesce(r.earliest_send,now()) from released r
where r.journey=m.journey and r.person=m.person and m.state='active' and m.withdrawn_at is null;
create unique index touch_open_campaign on lef_journey.touch(journey)
  where state in ('queued','dispatching','uncertain');
update lef_journey.pacing set settings=(settings-'HOURLY_LIMIT') ||
  jsonb_build_object('EMAIL_HOURLY_LIMIT',10,'WHATSAPP_HOURLY_LIMIT',10);
-- Two minutes between channels leaves room for variable intervals at 20 combined per hour.
update lef_journey.pacing set settings=jsonb_set(settings,'{MIN_GAP_MINUTES}','2')
where settings->>'MIN_GAP_MINUTES'='3' and settings->>'DAILY_LIMIT'='40'
and settings->>'EMAIL_LIMIT'='20' and settings->>'WHATSAPP_LIMIT'='20';
