import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowDownToLine, ArrowLeft, ArrowUpRight, Check, CircleAlert, LoaderCircle } from 'lucide-react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { Brand } from '../components/Brand'
import { depositMethods, getTransferMethod, transferMethods } from '../lib/transferMethods'
import { supabase } from '../lib/supabase'
import './AccountActionPage.css'

type AccountName = 'Everyday account' | 'Savings space'
type Direction = 'money_in' | 'money_out'
type LedgerRow = {
  id: number
  direction: Direction
  account_name: AccountName
  amount: number
  currency_code: string
  transfer_method: string
  destination: string
  created_at: string
}

type PendingTransfer = {
  userId: string
  accountName: AccountName
  amount: number
  currencyCode: string
  transferMethod: string
  destination: string
}

const accounts: AccountName[] = ['Everyday account', 'Savings space']

function isPendingTransfer(value: unknown): value is PendingTransfer {
  return typeof value === 'object'
    && value !== null
    && 'userId' in value
    && typeof value.userId === 'string'
    && 'accountName' in value
    && accounts.some((account) => account === value.accountName)
    && 'amount' in value
    && typeof value.amount === 'number'
    && Number.isFinite(value.amount)
    && value.amount > 0
    && value.amount <= 10_000_000
    && 'currencyCode' in value
    && typeof value.currencyCode === 'string'
    && /^[A-Z]{3}$/.test(value.currencyCode)
    && 'transferMethod' in value
    && typeof value.transferMethod === 'string'
    && transferMethods.some((method) => method.name === value.transferMethod)
    && 'destination' in value
    && typeof value.destination === 'string'
    && value.destination.length > 0
    && value.destination.length <= 100
}

function formatCurrency(value: number, currencyCode: string) {
  return new Intl.NumberFormat(undefined, { style: 'currency', currency: currencyCode }).format(value)
}

export default function AccountActionPage() {
  const location = useLocation()
  const navigate = useNavigate()
  const authorizationStep = location.pathname.endsWith('/authorize')
  const action = location.pathname.endsWith('/deposit') ? 'deposit' : 'transfer'
  const direction: Direction = action === 'deposit' ? 'money_in' : 'money_out'
  const urlMethod = new URLSearchParams(location.search).get('method')
  const selectedMethod = getTransferMethod(urlMethod)
  const pendingTransfer = isPendingTransfer(location.state) ? location.state : null
  const [userId, setUserId] = useState('')
  const [currencyCode, setCurrencyCode] = useState('USD')
  const [sessionLoading, setSessionLoading] = useState(Boolean(supabase))
  const [pageLoading, setPageLoading] = useState(Boolean(supabase))
  const [pageError, setPageError] = useState(supabase ? '' : 'Supabase is not configured.')
  const [saving, setSaving] = useState(false)
  const [transactions, setTransactions] = useState<LedgerRow[]>([])
  const [accountName, setAccountName] = useState<AccountName>(accounts[0])
  const [depositMethod, setDepositMethod] = useState('Cash deposit')
  const [savedTransaction, setSavedTransaction] = useState<LedgerRow | null>(null)

  useEffect(() => {
    if (!supabase) return

    let active = true
    const client = supabase
    client.auth.getSession().then(({ data, error }) => {
      if (!active) return
      if (error) setPageError(error.message)
      if (data.session?.user) setUserId(data.session.user.id)
      setSessionLoading(false)
    }).catch((caughtError: unknown) => {
      if (!active) return
      setPageError(caughtError instanceof Error ? caughtError.message : 'Unable to verify your sign-in.')
      setSessionLoading(false)
    })

    const { data: { subscription } } = client.auth.onAuthStateChange((_event, session) => {
      if (!active) return
      setUserId(session?.user.id ?? '')
      setSessionLoading(false)
    })
    return () => {
      active = false
      subscription.unsubscribe()
    }
  }, [])

  useEffect(() => {
    if (sessionLoading || !userId || !supabase) return
    let active = true
    const client = supabase
    async function loadAccount() {
      try {
        const [profileResult, transactionResult] = await Promise.all([
          client.from('profiles').select('currency_code, is_suspended').eq('id', userId).maybeSingle(),
          client.from('account_transactions')
            .select('id, direction, account_name, amount, currency_code, transfer_method, destination, created_at')
            .eq('user_id', userId)
            .order('created_at', { ascending: false })
            .order('id', { ascending: false }),
        ])
        if (!active) return
        if (profileResult.error) throw profileResult.error
        if (transactionResult.error) throw transactionResult.error
        if (profileResult.data?.is_suspended) {
          setPageError('This account is suspended. Contact support for assistance.')
          return
        }
        if (typeof profileResult.data?.currency_code === 'string' && /^[A-Z]{3}$/.test(profileResult.data.currency_code)) {
          setCurrencyCode(profileResult.data.currency_code)
        }
        setTransactions((transactionResult.data ?? []).map((row) => ({
          ...row,
          amount: Number(row.amount),
        })) as LedgerRow[])
      } catch (caughtError) {
        if (active) setPageError(caughtError instanceof Error ? caughtError.message : 'Unable to load your account.')
      } finally {
        if (active) {
          setSessionLoading(false)
          setPageLoading(false)
        }
      }
    }
    void loadAccount()
    return () => {
      active = false
    }
  }, [sessionLoading, userId])

  const accountBalance = useMemo(() => transactions
    .filter((transaction) => transaction.account_name === accountName && transaction.currency_code === currencyCode)
    .reduce((balance, transaction) => balance + (transaction.direction === 'money_in' ? transaction.amount : -transaction.amount), 0),
  [accountName, currencyCode, transactions])

  async function recordTransaction(transfer: {
    direction: Direction
    accountName: AccountName
    amount: number
    currencyCode: string
    transferMethod: string
    destination: string
  }) {
    if (!supabase) return
    setSaving(true)
    try {
      const { data: result, error } = await supabase.rpc('record_account_transaction', {
        p_direction: transfer.direction,
        p_account_name: transfer.accountName,
        p_amount: transfer.amount,
        p_currency_code: transfer.currencyCode,
        p_transfer_method: transfer.transferMethod,
        p_destination: transfer.destination,
      })
      if (error) throw error
      const row = Array.isArray(result) ? result[0] : result
      if (!row || typeof row !== 'object') throw new Error('The saved entry could not be verified.')
      const transaction = { ...row, amount: Number(row.amount) } as LedgerRow
      setTransactions((current) => [transaction, ...current])
      setSavedTransaction(transaction)
      toast.success(`${transfer.direction === 'money_in' ? 'Deposit' : 'Transfer'} recorded`, {
        description: 'Illustrative entry only. No real funds moved.',
      })
    } catch (caughtError) {
      toast.error('Could not record this entry', {
        description: caughtError instanceof Error ? caughtError.message : 'Please try again.',
      })
    } finally {
      setSaving(false)
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!supabase || !userId) return
    const data = new FormData(event.currentTarget)
    const amount = Number(data.get('amount'))
    let destination: string
    let method: string

    if (action === 'deposit') {
      method = depositMethod
      destination = String(data.get('deposit_note') ?? '').trim() || 'Illustrative deposit'
    } else {
      method = selectedMethod.name
      const values = Object.fromEntries(
        selectedMethod.fields.map((field) => [field.name, String(data.get(field.name) ?? '').trim()]),
      )
      destination = selectedMethod.makeDestination(values)
    }

    if (!Number.isFinite(amount) || amount <= 0 || amount > 10_000_000) {
      toast.error('Enter an amount greater than zero and no more than 10,000,000.')
      return
    }
    if (destination.length > 100) {
      toast.error('The recipient details are too long. Shorten them and try again.')
      return
    }
    if (action === 'transfer' && amount > accountBalance) {
      toast.error('The amount exceeds the available balance in this account.')
      return
    }

    if (action === 'transfer') {
      const transfer: PendingTransfer = {
        userId,
        accountName,
        amount,
        currencyCode,
        transferMethod: method,
        destination,
      }
      navigate(`/dashboard/transfer/authorize?method=${encodeURIComponent(method)}`, { state: transfer })
      return
    }

    await recordTransaction({
      direction,
      accountName,
      amount,
      currencyCode,
      transferMethod: method,
      destination,
    })
  }

  async function authorizeTransfer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!pendingTransfer) return
    toast.error('This demo has no authorization service, so the transfer cannot be completed.')
  }

  if (sessionLoading) {
    return <main className="account-action-state" role="status"><LoaderCircle className="account-action-spinner" size={24} /> Loading account…</main>
  }
  if (!supabase) return <main className="account-action-state"><Brand /><h1>Account actions unavailable.</h1><p role="alert">{pageError}</p><Link className="button button-dark" to="/login">Go to login</Link></main>
  if (!userId) return <Navigate to="/login" replace />
  if (pageLoading) return <main className="account-action-state" role="status"><LoaderCircle className="account-action-spinner" size={24} /> Loading account…</main>
  if (pageError) return <main className="account-action-state"><Brand /><h1>Could not open this page.</h1><p role="alert">{pageError}</p><Link className="button button-dark" to="/dashboard">Back to dashboard</Link></main>
  if (authorizationStep && (!pendingTransfer || pendingTransfer.userId !== userId)) {
    return <Navigate to={`/dashboard/transfer?method=${encodeURIComponent(selectedMethod.name)}`} replace />
  }

  return (
    <main className="account-action-page">
      <header className="account-action-header">
        <Brand />
        {authorizationStep && pendingTransfer
          ? <Link to={`/dashboard/transfer?method=${encodeURIComponent(pendingTransfer.transferMethod)}`}><ArrowLeft size={16} /> Edit transfer</Link>
          : <Link to="/dashboard"><ArrowLeft size={16} /> Back to dashboard</Link>}
      </header>
      <div className="account-action-content">
        <div className="account-action-heading">
          <p className="eyebrow">{action === 'deposit' ? 'MONEY IN' : authorizationStep ? 'DEMO AUTHORIZATION' : 'MONEY OUT'}</p>
          <h1>{savedTransaction ? 'Entry recorded.' : authorizationStep ? 'Authorize this transfer' : action === 'deposit' ? 'Deposit' : 'Transfer'}</h1>
          <p>{savedTransaction ? 'Your illustrative ledger was updated.' : authorizationStep ? 'Enter an authorization code to continue. This demo cannot verify codes or complete transfers.' : action === 'deposit' ? 'Record an illustrative deposit to one of your accounts.' : `Choose a route and enter the recipient details for your ${selectedMethod.name} transfer.`}</p>
        </div>

        <div className="account-action-disclosure"><CircleAlert size={18} /><p><strong>Illustrative only.</strong> This app is not a bank and does not connect to payment services. Use fictional details only; never enter real account numbers, credentials, wallet keys, authorization codes, or payment information.</p></div>

        {savedTransaction ? (
          <section className="account-action-panel account-action-success" aria-live="polite">
            <span className="account-action-success-icon"><Check size={25} /></span>
            <h2>{savedTransaction.direction === 'money_in' ? 'Deposit' : 'Transfer'} recorded</h2>
            <strong>{savedTransaction.direction === 'money_in' ? '+' : '−'}{formatCurrency(savedTransaction.amount, savedTransaction.currency_code)}</strong>
            <p>{savedTransaction.account_name} · {savedTransaction.transfer_method}</p>
            <Link className="button button-dark" to="/dashboard/activity">View activity</Link>
          </section>
        ) : authorizationStep && pendingTransfer ? (
          <section className="account-action-panel account-authorization-panel" aria-labelledby="authorization-heading">
            <div className="account-action-panel-heading"><p className="eyebrow">AUTHORIZATION REQUIRED</p><h2 id="authorization-heading">Authorization code</h2></div>
            <p className="account-authorization-note">No authorization service is connected. Do not enter a real bank code; this illustrative transfer cannot be completed.</p>
            <dl className="account-authorization-summary">
              <div><dt>Amount</dt><dd>{formatCurrency(pendingTransfer.amount, pendingTransfer.currencyCode)}</dd></div>
              <div><dt>From</dt><dd>{pendingTransfer.accountName}</dd></div>
              <div><dt>Route</dt><dd>{pendingTransfer.transferMethod}</dd></div>
              <div><dt>Recipient details</dt><dd>{pendingTransfer.destination}</dd></div>
            </dl>
            <form className="account-action-form" onSubmit={(event) => void authorizeTransfer(event)}>
              <label htmlFor="authorization-code">Authorization code</label>
              <input id="authorization-code" type="text" inputMode="numeric" autoComplete="off" maxLength={6} pattern="[0-9]{6}" placeholder="6-digit code" required />
              <button className="button button-dark" type="submit" disabled>
                Authorization unavailable
                <ArrowUpRight size={17} />
              </button>
              <small className="account-action-form-note">The code is not submitted or stored. Transfers cannot be completed in this demo.</small>
            </form>
          </section>
        ) : (
          <div className="account-action-columns">
            {action === 'transfer' && (
              <section className="account-action-panel account-route-panel" aria-labelledby="transfer-method-heading">
                <div className="account-action-panel-heading"><p className="eyebrow">SELECT A ROUTE</p><h2 id="transfer-method-heading">Transfer method</h2></div>
                <div className="account-route-grid">
                  {transferMethods.map(({ name, description, icon: Icon }) => (
                    <Link
                      className={`account-route-card ${selectedMethod.name === name ? 'active' : ''}`}
                      key={name}
                      to={`/dashboard/transfer?method=${encodeURIComponent(name)}`}
                      aria-current={selectedMethod.name === name ? 'true' : undefined}
                    >
                      <span><Icon size={22} /></span><strong>{name}</strong><small>{description}</small>
                    </Link>
                  ))}
                </div>
              </section>
            )}

            <section className="account-action-panel account-form-panel" aria-labelledby="account-form-heading">
              <div className="account-action-panel-heading"><p className="eyebrow">{action === 'deposit' ? 'DEPOSIT DETAILS' : selectedMethod.description.toUpperCase()}</p><h2 id="account-form-heading">{action === 'deposit' ? 'Add a ledger entry' : `${selectedMethod.name} details`}</h2></div>
              <form className="account-action-form" onSubmit={(event) => void submit(event)}>
                <label htmlFor="account-action-account">{action === 'deposit' ? 'Deposit to account' : 'Transfer from account'}</label>
                <select id="account-action-account" value={accountName} onChange={(event) => setAccountName(event.target.value as AccountName)}>
                  {accounts.map((name) => <option key={name}>{name}</option>)}
                </select>
                {action === 'transfer' && <p className="account-action-available">Illustrative available balance: <strong>{formatCurrency(accountBalance, currencyCode)}</strong></p>}

                {action === 'deposit' ? (
                  <>
                    <label htmlFor="deposit-method">Deposit method</label>
                    <select id="deposit-method" value={depositMethod} onChange={(event) => setDepositMethod(event.target.value)}>
                      {depositMethods.map((method) => <option key={method}>{method}</option>)}
                    </select>
                    <label htmlFor="deposit-note">Source or reference <span>Optional</span></label>
                    <input id="deposit-note" name="deposit_note" type="text" maxLength={100} placeholder="Fictional source or note" />
                  </>
                ) : (
                  <div className="account-method-fields">
                    {selectedMethod.fields.map((field) => (
                      <div className="account-method-field" key={field.name}>
                        <label htmlFor={`transfer-${field.name}`}>{field.label}</label>
                        {field.options ? (
                          <select id={`transfer-${field.name}`} name={field.name} defaultValue={field.options[0]} required>
                            {field.options.map((option) => <option key={option}>{option}</option>)}
                          </select>
                        ) : (
                          <input
                            id={`transfer-${field.name}`}
                            name={field.name}
                            type={field.type ?? 'text'}
                            inputMode={field.inputMode}
                            autoComplete="off"
                            maxLength={field.maxLength}
                            placeholder={field.placeholder}
                            required
                          />
                        )}
                      </div>
                    ))}
                  </div>
                )}

                <label htmlFor="account-action-amount">Amount ({currencyCode})</label>
                <div className="account-action-amount"><span>{currencyCode}</span><input id="account-action-amount" name="amount" type="number" min="0.000001" max="10000000" step="any" placeholder="0.00" required /></div>
                <button className="button button-dark" type="submit" disabled={saving}>
                  {saving ? 'Recording…' : action === 'deposit' ? 'Record deposit' : 'Continue to demo authorization'}
                  {action === 'deposit' ? <ArrowDownToLine size={17} /> : <ArrowUpRight size={17} />}
                </button>
                <small className="account-action-form-note">{action === 'deposit' ? 'No money will be moved. Only this illustrative ledger entry is saved.' : 'No money will be moved. The illustrative transfer is saved after the demo check.'}</small>
              </form>
            </section>
          </div>
        )}
      </div>
    </main>
  )
}
