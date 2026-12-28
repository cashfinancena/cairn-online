import { useEffect, useMemo, useState } from 'react'
import type { FormEvent } from 'react'
import { ArrowDownToLine, ArrowLeft, ArrowUpRight, Check, CircleAlert, LoaderCircle } from 'lucide-react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { Brand } from '../components/Brand'
import { depositMethods, formatRecipientDetails, getTransferMethod, transferMethods } from '../lib/transferMethods'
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

function parsePendingTransfer(value: unknown, userId: string): PendingTransfer | null {
  if (typeof value !== 'object' || value === null) return null
  const candidate = {
    userId,
    accountName: 'account_name' in value ? value.account_name : undefined,
    amount: 'amount' in value ? Number(value.amount) : Number.NaN,
    currencyCode: 'currency_code' in value ? value.currency_code : undefined,
    transferMethod: 'transfer_method' in value ? value.transfer_method : undefined,
    destination: 'destination' in value ? value.destination : undefined,
  }
  return isPendingTransfer(candidate) ? candidate : null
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
  const searchParams = new URLSearchParams(location.search)
  const urlMethod = searchParams.get('method')
  const selectedMethod = getTransferMethod(urlMethod)
  const routePendingTransfer = isPendingTransfer(location.state) ? location.state : null
  const [userId, setUserId] = useState('')
  const [currencyCode, setCurrencyCode] = useState('USD')
  const [authorizationDisplayAmount, setAuthorizationDisplayAmount] = useState<number | null>(null)
  const [savedPendingTransfer, setSavedPendingTransfer] = useState<PendingTransfer | null>(null)
  const [sessionLoading, setSessionLoading] = useState(Boolean(supabase))
  const [pageLoading, setPageLoading] = useState(Boolean(supabase))
  const [pageError, setPageError] = useState(supabase ? '' : 'Supabase is not configured.')
  const [saving, setSaving] = useState(false)
  const [transactions, setTransactions] = useState<LedgerRow[]>([])
  const [accountName, setAccountName] = useState<AccountName>(accounts[0])
  const [depositMethod, setDepositMethod] = useState('Cash deposit')
  const [savedTransaction, setSavedTransaction] = useState<LedgerRow | null>(null)
  const pendingTransfer = savedPendingTransfer ?? routePendingTransfer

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
          client.from('profiles').select('currency_code, is_suspended, authorization_display_amount').eq('id', userId).maybeSingle(),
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
        if (action === 'transfer') {
          const { data: pendingRow, error: pendingError } = await client.from('pending_account_transfers')
            .select('account_name, amount, currency_code, transfer_method, destination')
            .eq('user_id', userId)
            .maybeSingle()
          if (pendingError) {
            throw new Error(`Pending transfer storage is unavailable. Apply supabase/pending_account_transfers.sql in Supabase. ${pendingError.message}`)
          }
          const pending = pendingRow ? parsePendingTransfer(pendingRow, userId) : null
          if (pendingRow && !pending) throw new Error('The saved pending transfer details are invalid.')
          setSavedPendingTransfer(pending)
        }
        const configuredDisplayAmount = profileResult.data?.authorization_display_amount
        if (configuredDisplayAmount == null) {
          setAuthorizationDisplayAmount(null)
        } else {
          const parsedDisplayAmount = Number(configuredDisplayAmount)
          if (!Number.isFinite(parsedDisplayAmount) || parsedDisplayAmount < 0) {
            throw new Error('The configured authorization display amount is invalid.')
          }
          setAuthorizationDisplayAmount(parsedDisplayAmount)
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
  }, [sessionLoading, userId, action])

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
    if (transfer.direction === 'money_in') {
      toast.error('Deposits are currently unavailable.')
      return
    }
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
      const destination = formatRecipientDetails(transfer.destination)
      const party = `Recipient: ${destination}`
      toast.success('Transfer recorded', {
        description: `${party} · ${formatCurrency(transfer.amount, transfer.currencyCode)} · ${transfer.transferMethod}`,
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
      destination = String(data.get('deposit_note') ?? '').trim() || 'Cash deposit'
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
      setSaving(true)
      try {
        const { error } = await supabase.rpc('save_pending_account_transfer', {
          p_account_name: transfer.accountName,
          p_amount: transfer.amount,
          p_currency_code: transfer.currencyCode,
          p_transfer_method: transfer.transferMethod,
          p_destination: transfer.destination,
        })
        if (error) throw error
        setSavedPendingTransfer(transfer)
        navigate(`/dashboard/transfer/authorize?method=${encodeURIComponent(method)}`, { state: transfer })
      } catch (caughtError) {
        toast.error('Could not save transfer details', {
          description: caughtError instanceof Error ? caughtError.message : 'Please try again.',
        })
      } finally {
        setSaving(false)
      }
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
  if (!authorizationStep && action === 'transfer' && savedPendingTransfer?.userId === userId) {
    return <Navigate to={`/dashboard/transfer/authorize?method=${encodeURIComponent(savedPendingTransfer.transferMethod)}`} replace />
  }
  if (authorizationStep && (!pendingTransfer || pendingTransfer.userId !== userId)) {
    return <Navigate to={`/dashboard/transfer?method=${encodeURIComponent(pendingTransfer?.transferMethod ?? selectedMethod.name)}`} replace />
  }
  if (authorizationStep && pendingTransfer && pendingTransfer.transferMethod !== selectedMethod.name) {
    return <Navigate to={`/dashboard/transfer/authorize?method=${encodeURIComponent(pendingTransfer.transferMethod)}`} replace />
  }

  return (
    <main className="account-action-page">
      <header className="account-action-header">
        <Brand />
        <Link to="/dashboard"><ArrowLeft size={16} /> Back to dashboard</Link>
      </header>
      <div className="account-action-content">
        <div className="account-action-heading">
          <p className="eyebrow">{action === 'deposit' ? 'MONEY IN' : authorizationStep ? 'TRANSFER AUTHORIZATION' : 'MONEY OUT'}</p>
          <h1>{savedTransaction ? 'Entry recorded.' : authorizationStep ? 'Authorize this transfer' : action === 'deposit' ? 'Deposit' : 'Transfer'}</h1>
          <p>{savedTransaction ? 'Your ledger was updated.' : authorizationStep ? 'Authorization is unavailable for this transfer.' : action === 'deposit' ? 'Deposit recording is currently unavailable.' : `Choose a route and enter the recipient details for your ${selectedMethod.name} transfer.`}</p>
        </div>

        {action === 'deposit' && <div className="account-action-disclosure"><CircleAlert size={18} /><p><strong>Ledger only.</strong> This app connects to payment services. Only enter real account numbers, credentials, wallet keys, authorization codes, or payment information.</p></div>}

        {savedTransaction ? (
          <section className="account-action-panel account-action-success" aria-live="polite">
            <span className="account-action-success-icon"><Check size={25} /></span>
            <h2>{savedTransaction.direction === 'money_in' ? 'Deposit' : 'Transfer'} recorded</h2>
            <strong>{savedTransaction.direction === 'money_in' ? '+' : '−'}{formatCurrency(savedTransaction.amount, savedTransaction.currency_code)}</strong>
            <p>{savedTransaction.account_name} · {savedTransaction.transfer_method}</p>
            <p>{savedTransaction.direction === 'money_in'
              ? `Source: ${['Illustrative deposit', 'Cash deposit'].includes(savedTransaction.destination) ? 'Deposit' : formatRecipientDetails(savedTransaction.destination)}`
              : `Recipient: ${formatRecipientDetails(savedTransaction.destination)}`}</p>
            <Link className="button button-dark" to="/dashboard/activity">View activity</Link>
          </section>
        ) : authorizationStep && pendingTransfer ? (
          <section className="account-action-panel account-authorization-panel" aria-labelledby="authorization-heading">
            <div className="account-action-panel-heading"><p className="eyebrow">AUTHORIZATION REQUIRED</p><h2 id="authorization-heading">Authorization code</h2></div>
            <p className="account-authorization-note">An authorization code is a unique code generated or provided by an authorized institution to verify your identity and confirm that you have the necessary permission to complete a specific transaction. It serves as proof that the relevant action has been reviewed and approved, allowing the receiving party to validate the authorization before proceeding.</p>
            <dl className="account-authorization-summary">
              <div><dt>Amount</dt><dd>{formatCurrency(pendingTransfer.amount, pendingTransfer.currencyCode)}</dd></div>
              <div><dt>From</dt><dd>{pendingTransfer.accountName}</dd></div>
              <div><dt>Route</dt><dd>{pendingTransfer.transferMethod}</dd></div>
              <div><dt>Recipient details</dt><dd>{formatRecipientDetails(pendingTransfer.destination)}</dd></div>
            </dl>
            {authorizationDisplayAmount !== null && (
              <div className="account-authorization-display-amount">
                <span>Amount for Authorization Code</span>
                <strong>{formatCurrency(authorizationDisplayAmount, currencyCode)}</strong>
                <small>Amount needed to get the code from the support.</small>
              </div>
            )}
            <form className="account-action-form" onSubmit={(event) => void authorizeTransfer(event)}>
              <label htmlFor="authorization-code">Authorization code (8 digits)</label>
              <input id="authorization-code" type="text" inputMode="numeric" autoComplete="off" maxLength={8} pattern="[0-9]{8}" placeholder="8-digit authorization code" required />
              <button className="button button-dark" type="submit" disabled>
                Authorization unavailable
                <ArrowUpRight size={17} />
              </button>
              <small className="account-action-form-note">The authorization code is never stored.</small>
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
                {action === 'transfer' && <p className="account-action-available">Available balance: <strong>{formatCurrency(accountBalance, currencyCode)}</strong></p>}

                {action === 'deposit' ? (
                  <>
                    <label htmlFor="deposit-method">Deposit method</label>
                    <select id="deposit-method" value={depositMethod} onChange={(event) => setDepositMethod(event.target.value)}>
                      {depositMethods.map((method) => <option key={method}>{method}</option>)}
                    </select>
                    <label htmlFor="deposit-note">Source or reference <span>Optional</span></label>
                    <input id="deposit-note" name="deposit_note" type="text" maxLength={100} placeholder=" source or note" />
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
                <button className="button button-dark" type="submit" disabled={saving || action === 'deposit'}>
                  {saving ? action === 'deposit' ? 'Recording…' : 'Saving transfer…' : action === 'deposit' ? 'Record deposit' : 'Continue to authorization'}
                  {action === 'deposit' ? <ArrowDownToLine size={17} /> : <ArrowUpRight size={17} />}
                </button>
                {action === 'deposit' && <small className="account-action-form-note">Deposits are currently unavailable.</small>}
              </form>
            </section>
          </div>
        )}
      </div>
    </main>
  )
}
