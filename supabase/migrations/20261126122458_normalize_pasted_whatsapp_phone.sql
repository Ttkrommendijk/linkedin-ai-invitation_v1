-- Normalize a CRM number only for this Brazilian outreach installation.
create or replace function lef_journey.whatsapp_phone(raw_phone text) returns text
language sql immutable strict parallel safe
set search_path = pg_catalog
as $$
  with cleaned as (
    select regexp_replace(raw_phone, U&'[[:space:]().\00a0\2007\202f\061c\200b-\200f\202a-\202e\2066-\2069\feff\2010-\2015\2212-]', '', 'g') as n
  ), international as (
    select case
      when n ~ '^[0-9]{10,11}$' then '+55' || n
      when n ~ '^55[0-9]{10,11}$' then '+' || n
      when n like '+%' then n
    end as n from cleaned
  )
  select case
    when n like '+55%' then
      case when n ~ '^[+]55[1-9][1-9]([2-9][0-9]{7}|9[0-9]{8})$' then n end
    when n ~ '^[+][1-9][0-9]{7,14}$' then n
  end from international
$$;
