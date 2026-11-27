import type { Account, BalanceRow } from '../api/client'
import { parseLocalDate } from './date'

export const STALE_BALANCE_DAYS = 14

export interface StaleAccount { id: number; name: string; lastDate: string; days: number }

/** Active accounts whose most recent balance is more than `maxDays` old, oldest first.
 *  Accounts with no balance at all are skipped: they may simply not track balances. */
export function findStaleAccounts(balances: BalanceRow[], accounts: Account[], today: string, maxDays = STALE_BALANCE_DAYS): StaleAccount[] {
  const latest = new Map<number, string>()
  for (const b of balances) if (b.date <= today && b.date > (latest.get(b.account_id) ?? '')) latest.set(b.account_id, b.date)
  const now = parseLocalDate(today).getTime()
  return accounts
    .filter(a => a.active && latest.has(a.id))
    .map(a => {
      const lastDate = latest.get(a.id)!
      return { id: a.id, name: a.name, lastDate, days: Math.round((now - parseLocalDate(lastDate).getTime()) / 86_400_000) }
    })
    .filter(a => a.days > maxDays)
    .sort((a, b) => b.days - a.days || a.name.localeCompare(b.name))
}

/** Link that opens the manual "Aggiungi saldo" form, optionally preselecting an account. */
export function addBalanceLink(accountId?: number): string {
  return `/wealth/accounts?action=add${accountId ? `&account_id=${accountId}` : ''}`
}

/** Link that opens the "Saldi da aggiornare" checklist with every stale account. */
export const UPDATE_STALE_LINK = '/wealth/accounts?action=update'

/** Parses amounts typed the Italian or English way: "1.491,50", "1,491.50", "1491.5", "€ 1 491". */
export function parseAmountInput(raw: string): number | null {
  let s = raw.replace(/[\s€$£]/g, '')
  if (!s) return null
  const lastComma = s.lastIndexOf(','), lastDot = s.lastIndexOf('.')
  if (lastComma > -1 && lastDot > -1) s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '')
  else if (lastComma > -1) s = /^-?\d{1,3}(,\d{3})+$/.test(s) ? s.replace(/,/g, '') : s.replace(',', '.')
  // Italian thousands ("1.491", "12.000.000"); a leading 0 ("0.125") stays a decimal. The UI echoes the parsed value.
  else if (/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(s)) s = s.replace(/\./g, '')
  if (!/^-?\d+(\.\d+)?$/.test(s)) return null
  return Number(s)
}
