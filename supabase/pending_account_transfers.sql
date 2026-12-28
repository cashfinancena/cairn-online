-- Run after account_ledger.sql and admin_dashboard.sql.

create table if not exists public.pending_account_transfers (
  user_id uuid primary key references auth.users (id) on delete cascade,
  account_name text not null check (account_name in ('Everyday account', 'Savings space')),
  amount numeric not null check (amount > 0 and amount <= 10000000),
  currency_code text not null check (currency_code ~ '^[A-Z]{3}$'),
  transfer_method text not null check (transfer_method in (
    'Local transfer',
    'Cash App',
    'PayPal',
    'USDT',
    'Wise',
    'Venmo',
    'Other'
  )),
  destination text not null check (pg_catalog.length(pg_catalog.btrim(destination)) between 1 and 100),
  updated_at timestamptz not null default now()
);

alter table public.pending_account_transfers enable row level security;
revoke all on table public.pending_account_transfers from anon, authenticated;
grant select on table public.pending_account_transfers to authenticated;

drop policy if exists "Users can read their own pending transfer" on public.pending_account_transfers;
create policy "Users can read their own pending transfer"
  on public.pending_account_transfers
  for select
  to authenticated
  using ((select auth.uid()) = user_id);

create or replace function public.save_pending_account_transfer(
  p_account_name text,
  p_amount numeric,
  p_currency_code text,
  p_transfer_method text,
  p_destination text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_user_id uuid := auth.uid();
  profile_currency text;
  account_is_suspended boolean;
  available_balance numeric;
begin
  if current_user_id is null then
    raise exception 'Sign in to save transfer details.';
  end if;

  if p_account_name is null or p_account_name not in ('Everyday account', 'Savings space') then
    raise exception 'Choose a valid account.';
  end if;

  if p_amount is null
    or p_amount::text in ('NaN', 'Infinity', '-Infinity')
    or p_amount <= 0
    or p_amount > 10000000 then
    raise exception 'Enter an amount greater than zero and no more than 10,000,000.';
  end if;

  if p_currency_code is null or p_currency_code !~ '^[A-Z]{3}$' then
    raise exception 'Choose a valid currency.';
  end if;

  if p_transfer_method is null or p_transfer_method not in (
    'Local transfer',
    'Cash App',
    'PayPal',
    'USDT',
    'Wise',
    'Venmo',
    'Other'
  ) then
    raise exception 'Choose a supported transfer method.';
  end if;

  if p_destination is null
    or pg_catalog.length(pg_catalog.btrim(p_destination)) = 0
    or pg_catalog.length(p_destination) > 100 then
    raise exception 'Enter recipient details with 1 to 100 characters.';
  end if;

  select profile.currency_code, profile.is_suspended
  into profile_currency, account_is_suspended
  from public.profiles as profile
  where profile.id = current_user_id;

  if not found or profile_currency is null or profile_currency <> p_currency_code then
    raise exception 'The transfer currency must match your profile currency.';
  end if;

  if account_is_suspended then
    raise exception 'This account is suspended. Contact support for assistance.';
  end if;

  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended(current_user_id::text || ':' || p_account_name, 0)
  );

  select coalesce(sum(
    case
      when transaction.direction = 'money_in' then transaction.amount
      else -transaction.amount
    end
  ), 0)
  into available_balance
  from public.account_transactions as transaction
  where transaction.user_id = current_user_id
    and transaction.account_name = p_account_name
    and transaction.currency_code = p_currency_code;

  if p_amount > available_balance then
    raise exception 'The amount exceeds the available balance in this account.';
  end if;

  insert into public.pending_account_transfers (
    user_id,
    account_name,
    amount,
    currency_code,
    transfer_method,
    destination,
    updated_at
  )
  values (
    current_user_id,
    p_account_name,
    p_amount,
    p_currency_code,
    p_transfer_method,
    pg_catalog.btrim(p_destination),
    now()
  )
  on conflict (user_id) do update
  set
    account_name = excluded.account_name,
    amount = excluded.amount,
    currency_code = excluded.currency_code,
    transfer_method = excluded.transfer_method,
    destination = excluded.destination,
    updated_at = excluded.updated_at;
end;
$$;

revoke all on function public.save_pending_account_transfer(text, numeric, text, text, text)
  from public, anon, authenticated;
grant execute on function public.save_pending_account_transfer(text, numeric, text, text, text)
  to authenticated;

notify pgrst, 'reload schema';
