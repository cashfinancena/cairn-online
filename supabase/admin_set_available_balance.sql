-- Run after account_ledger.sql and admin_dashboard.sql have created the
-- account ledger, admin_users table, and public.is_admin().

alter table public.user_activity
  drop constraint if exists user_activity_event_type_check;

alter table public.user_activity
  add constraint user_activity_event_type_check
  check (event_type in (
    'account_created',
    'signed_in',
    'sign_out_requested',
    'deposit_preview',
    'transfer_preview',
    'available_balance_set',
    'account_suspended',
    'account_reactivated'
  ));

create table if not exists public.admin_audit_log (
  id bigint generated always as identity primary key,
  actor_user_id uuid references auth.users (id) on delete set null,
  action text not null check (action in ('user_suspended', 'user_reactivated', 'user_deleted', 'user_balance_set', 'authorization_amount_set')),
  subject_user_id uuid,
  subject_email text not null,
  created_at timestamptz not null default now()
);

alter table public.admin_audit_log
  drop constraint if exists admin_audit_log_action_check;

alter table public.admin_audit_log
  add constraint admin_audit_log_action_check
  check (action in ('user_suspended', 'user_reactivated', 'user_deleted', 'user_balance_set', 'authorization_amount_set'));

alter table public.admin_audit_log enable row level security;
revoke all on table public.admin_audit_log from anon, authenticated;
grant select on table public.admin_audit_log to authenticated;

drop policy if exists "Admins can read admin audit history" on public.admin_audit_log;
create policy "Admins can read admin audit history"
  on public.admin_audit_log
  for select
  to authenticated
  using ((select public.is_admin()));

create or replace function public.admin_set_user_available_balance(
  p_user_id uuid,
  p_available_balance numeric
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  target_email text;
  target_currency text;
  current_balance numeric;
  account_balance numeric;
  remaining_reduction numeric;
  adjustment_amount numeric;
  account_to_adjust text;
begin
  if current_user_id is null or not public.is_admin() then
    raise exception 'Administrator access is required.';
  end if;

  if p_user_id is null
    or p_available_balance is null
    or p_available_balance::text in ('NaN', 'Infinity', '-Infinity')
    or p_available_balance < 0
    or p_available_balance > 10000000
    or p_available_balance <> pg_catalog.round(p_available_balance, 6) then
    raise exception 'Enter an available balance from 0 to 10,000,000 with no more than six decimal places.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text || ':Everyday account', 0)
  );
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(p_user_id::text || ':Savings space', 0)
  );

  select profile.email, profile.currency_code
  into target_email, target_currency
  from public.profiles as profile
  where profile.id = p_user_id
  for update;

  if not found then
    raise exception 'The selected user does not exist.';
  end if;

  if target_currency is null or target_currency !~ '^[A-Z]{3}$' then
    raise exception 'The selected user does not have a valid currency.';
  end if;

  select coalesce(sum(
    case
      when transaction.direction = 'money_in' then transaction.amount
      else -transaction.amount
    end
  ), 0)
  into current_balance
  from public.account_transactions as transaction
  where transaction.user_id = p_user_id
    and transaction.currency_code = target_currency;

  if current_balance < 0 then
    raise exception 'The current ledger balance is negative and cannot be reset safely.';
  end if;

  if p_available_balance > current_balance then
    adjustment_amount := p_available_balance - current_balance;
    insert into public.account_transactions (
      user_id, direction, account_name, amount, currency_code, transfer_method, destination
    )
    values (
      p_user_id, 'money_in', 'Everyday account', adjustment_amount, target_currency,
      'Admin adjustment', 'Available balance set by administrator'
    );
  elsif p_available_balance < current_balance then
    remaining_reduction := current_balance - p_available_balance;

    foreach account_to_adjust in array array['Everyday account', 'Savings space']
    loop
      select coalesce(sum(
        case
          when transaction.direction = 'money_in' then transaction.amount
          else -transaction.amount
        end
      ), 0)
      into account_balance
      from public.account_transactions as transaction
      where transaction.user_id = p_user_id
        and transaction.currency_code = target_currency
        and transaction.account_name = account_to_adjust;

      adjustment_amount := least(remaining_reduction, greatest(account_balance, 0));
      if adjustment_amount > 0 then
        insert into public.account_transactions (
          user_id, direction, account_name, amount, currency_code, transfer_method, destination
        )
        values (
          p_user_id, 'money_out', account_to_adjust, adjustment_amount, target_currency,
          'Admin adjustment', 'Available balance set by administrator'
        );
        remaining_reduction := remaining_reduction - adjustment_amount;
      end if;
    end loop;

    if remaining_reduction > 0 then
      raise exception 'The current account balances could not be adjusted safely.';
    end if;
  end if;

  insert into public.admin_audit_log (actor_user_id, action, subject_user_id, subject_email)
  values (current_user_id, 'user_balance_set', p_user_id, target_email);

  insert into public.user_activity (user_id, event_type, description)
  values (
    p_user_id,
    'available_balance_set',
    'Your available balance was updated to '
      || p_available_balance::text || ' ' || target_currency || '.'
  );
end;
$$;

revoke all on function public.admin_set_user_available_balance(uuid, numeric) from public, anon, authenticated;
grant execute on function public.admin_set_user_available_balance(uuid, numeric) to authenticated;

update public.user_activity
set description = 'Your available balance was updated to '
  || substring(
    description
    from '^An administrator set your illustrative available balance to (.*)[.] No real funds moved[.]$'
  )
where event_type = 'available_balance_set'
  and description like 'An administrator set your illustrative available balance to %No real funds moved.%';

notify pgrst, 'reload schema';
