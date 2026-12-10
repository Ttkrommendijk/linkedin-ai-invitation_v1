-- The former campaign-wide key guarantees the narrower channel key is unique.
create unique index touch_open_campaign_channel on lef_journey.touch(journey, channel)
  where state in ('queued','dispatching');
drop index lef_journey.touch_open_campaign;
