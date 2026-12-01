-- A missing receipt reserves the person until reconciliation. Other people can proceed.
-- touch_open_person still includes uncertain attempts across campaigns.
drop index lef_journey.touch_open_campaign;
create unique index touch_open_campaign on lef_journey.touch(journey)
  where state in ('queued','dispatching');
