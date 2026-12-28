-- Run after admin_dashboard.sql has created public.profiles,
-- public.admin_audit_log, and public.is_admin().

alter table public.profiles
  add column if not exists authorization_display_amount numeric(20, 6);

alter table public.admin_audit_log
  drop constraint if exists admin_audit_log_action_check;

alter table public.admin_audit_log
  add constraint admin_audit_log_action_check
  check (action in (
    'user_suspended',
    'user_reactivated',
    'user_deleted',
    'user_balance_set',
    'authorization_amount_set'
  ));

create or replace function public.admin_set_user_authorization_display_amount(
  p_user_id uuid,
  p_display_amount numeric
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  target_email text;
begin
  if current_user_id is null or not public.is_admin() then
    raise exception 'Administrator access is required.';
  end if;

  if p_user_id is null
    or (p_display_amount is not null and (
      p_display_amount::text in ('NaN', 'Infinity', '-Infinity')
      or p_display_amount < 0
      or p_display_amount > 10000000
      or p_display_amount <> pg_catalog.round(p_display_amount, 6)
    )) then
    raise exception 'Enter a display amount from 0 to 10,000,000 with no more than six decimal places, or clear it.';
  end if;

  select profile.email
  into target_email
  from public.profiles as profile
  where profile.id = p_user_id
  for update;

  if not found then
    raise exception 'The selected user does not exist.';
  end if;

  update public.profiles
  set authorization_display_amount = p_display_amount
  where id = p_user_id;

  insert into public.admin_audit_log (actor_user_id, action, subject_user_id, subject_email)
  values (current_user_id, 'authorization_amount_set', p_user_id, target_email);
end;
$$;

revoke all on function public.admin_set_user_authorization_display_amount(uuid, numeric) from public, anon, authenticated;
grant execute on function public.admin_set_user_authorization_display_amount(uuid, numeric) to authenticated;

notify pgrst, 'reload schema';
