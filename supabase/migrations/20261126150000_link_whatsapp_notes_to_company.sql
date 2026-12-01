-- The default Notes filter on a person detail page uses note.company_id.
grant select(company_id) on public.linkedin_invitations to lef_campaign_runtime;

create function lef_journey.link_whatsapp_note_company() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  select p.company_id into new.company_id
  from public.linkedin_invitations p where p.id=new.main_person_id;
  return new;
end $$;
revoke all on function lef_journey.link_whatsapp_note_company() from public;

create trigger link_whatsapp_note_company before insert on public.note
for each row when (new.company_id is null and new.main_person_id is not null
  and new.notes_type='whatsapp' and new.note_title like 'WhatsApp / %')
execute function lef_journey.link_whatsapp_note_company();

update public.note n set company_id=p.company_id
from public.linkedin_invitations p where p.id=n.main_person_id and p.company_id is not null
and n.company_id is null and n.notes_type='whatsapp' and n.note_title like 'WhatsApp / %';
