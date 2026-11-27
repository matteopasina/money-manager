import { useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import Accounts from '../Accounts'
import Balances from '../Balances'
import StaleBalancesPanel from './StaleBalancesPanel'

export default function WealthAccounts() {
  const [accountsVersion, setAccountsVersion] = useState(0)
  const [checklistVersion, setChecklistVersion] = useState(0)
  const [balancesVersion, setBalancesVersion] = useState(0)
  const [searchParams] = useSearchParams()
  const action = searchParams.get('action')
  // Balances reads ?action=add&account_id= on mount; remount it when an "Aggiungi saldo" link on this page changes them.
  const addKey = action === 'add' ? `add-${searchParams.get('account_id') ?? ''}` : 'list'
  return <div className="workspace-stack">
    <StaleBalancesPanel key={action ?? 'none'} version={accountsVersion + checklistVersion} focusOnMount={action === 'update'} onSaved={() => setBalancesVersion(v => v + 1)} />
    <Accounts embedded onAccountsChange={() => setAccountsVersion(v => v + 1)} />
    <Balances key={addKey} embedded accountsVersion={accountsVersion + balancesVersion} onBalancesChange={() => setChecklistVersion(v => v + 1)} />
  </div>
}
