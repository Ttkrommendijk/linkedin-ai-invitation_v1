alter table lef_attribution.short_link add column display_name text
  check (display_name is null or (length(trim(display_name)) between 1 and 160));
grant update (display_name) on lef_attribution.short_link to lef_campaign_runtime;
