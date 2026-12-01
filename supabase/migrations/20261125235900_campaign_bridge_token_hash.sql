alter table lef_journey.installation add column bridge_token_hash bytea check (octet_length(bridge_token_hash) = 32);
