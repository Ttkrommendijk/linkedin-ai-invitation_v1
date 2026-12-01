alter table lef_journey.campaign
  alter column max_attempts drop not null,
  add column email_max int check (email_max between 0 and 20),
  add column whatsapp_max int check (whatsapp_max between 0 and 20),
  add check ((max_attempts is not null and email_max is null and whatsapp_max is null)
          or (max_attempts is null and email_max is not null and whatsapp_max is not null));

alter table lef_journey.authorization
  alter column max_attempts drop not null,
  add column email_max int check (email_max between 0 and 20),
  add column whatsapp_max int check (whatsapp_max between 0 and 20),
  add check ((max_attempts is not null and email_max is null and whatsapp_max is null)
          or (max_attempts is null and email_max is not null and whatsapp_max is not null));

