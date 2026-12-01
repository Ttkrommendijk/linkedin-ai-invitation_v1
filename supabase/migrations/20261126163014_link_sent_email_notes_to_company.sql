-- Serialize provider acknowledgements with the historical repair.
lock table public.crm_email_messages in share row exclusive mode;

grant select(company_id) on public.linkedin_invitations to lef_campaign_runtime;
grant insert(company_id) on public.note to lef_campaign_runtime;

create or replace function public.crm_email_record_interaction() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare contact_company uuid;
begin
  if new.provider_id is not null and new.note_id is null and new.contact_id is not null then
    select p.company_id into contact_company from public.linkedin_invitations p
    where p.id=new.contact_id and p.uuid=new.owner_user_id;
    if not found then
      raise exception 'Email contact is not owned by this user';
    end if;
    insert into public.note(creator,main_person_id,company_id,note_title,note_description,notes_type,date,status,archived)
    values(new.owner_user_id,new.contact_id,contact_company,new.subject,
      new.body_text || E'\n\nEmail submitted to Resend. Delivery is tracked separately.\nResend ID: ' || new.provider_id,
      'email',coalesce(new.accepted_at,now()),'ready',false)
    returning note_id into new.note_id;
  end if;
  return new;
end;
$$;

update public.note n set company_id=p.company_id
from public.crm_email_messages m
join public.linkedin_invitations p on p.id=m.contact_id and p.uuid=m.owner_user_id
where m.note_id=n.note_id and n.main_person_id=p.id and n.creator=m.owner_user_id
  and m.provider_id is not null and n.notes_type='email'
  and n.company_id is null and p.company_id is not null;
