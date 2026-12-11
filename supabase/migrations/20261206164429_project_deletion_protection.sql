alter table public.project_items
  add column deletion_protected boolean not null default false;

create function public.guard_protected_project()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    raise exception using errcode = '23514', message = 'This project is protected from deletion';
  end if;
  if new.kind <> old.kind then
    raise exception using errcode = '23514', message = 'A protected project cannot be demoted';
  end if;
  if not new.deletion_protected and current_user <> 'postgres' then
    raise exception using errcode = '23514', message = 'Clearing project deletion protection requires database administration';
  end if;
  return new;
end;
$$;

create trigger guard_protected_project
before delete or update of deletion_protected, kind on public.project_items
for each row when (old.deletion_protected)
execute function public.guard_protected_project();
