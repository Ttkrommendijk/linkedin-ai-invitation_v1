alter table lef_journey.touch
  add column linkedin_approved_at timestamptz,
  add column linkedin_approval_hash bytea;
