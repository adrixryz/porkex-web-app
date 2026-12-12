import type {
  Account,
  BudgetPeriod,
  BudgetsResponse,
  DashboardResponse,
  Transaction
} from '@/types'
import { readCache, readFallbackCache } from './cache'
import { endOfMonth, endOfWeek, parseDateOnly, startOfWeek, toDateOnly } from './date'
import { getFirstDayOfWeek } from './preferences'

function accountScope(accounts: Account[], selected: string | null) {
  const main = accounts.find(account => account.isMain)?.id
  if (!main) return null
  const included = selected
    ? accounts.filter(account => account.id === selected && !account.archived && !account.isGoal)
    : accounts.filter(account => !account.excludeFromTotalBalance)
  if (selected && !included.length) return null
  return { main, included, ids: new Set(included.map(account => account.id)) }
}

const cents = (amount: number) => Math.round(amount * 100)
const day = (row: Transaction) => row.date.slice(0, 10)

export function buildLocalDashboard(
  rows: Transaction[],
  accounts: Account[],
  selected: string | null,
  from: string,
  to: string
): DashboardResponse | null {
  const scope = accountScope(accounts, selected)
  if (!scope) return null
  let earliestDate: string | null = null
  let totalIncome = 0
  let totalExpense = 0
  const groups = new Map<
    number,
    { label: string; color: string; income: number; expense: number }
  >()
  const recent: Transaction[] = []
  for (const row of rows) {
    if (!scope.ids.has(row.accountId ?? scope.main)) continue
    const date = day(row)
    if (!earliestDate || date < earliestDate) earliestDate = date
    if (date < from || date > to) continue
    recent.push(row)
    const value = cents(row.amount)
    if (row.type === 'Income') totalIncome += value
    else totalExpense += value
    if (!row.category) continue
    const group = groups.get(row.categoryId) ?? {
      label: row.category.name,
      color: row.category.color || '#ccc',
      income: 0,
      expense: 0
    }
    if (row.type === 'Income') group.income += value
    else group.expense += value
    groups.set(row.categoryId, group)
  }
  const categories = [...groups.entries()].sort(([a], [b]) => a - b).map(([, group]) => group)
  const breakdown = (type: 'income' | 'expense') =>
    categories
      .filter(group => group[type] !== 0)
      .map(({ label, color, [type]: value }) => ({ label, color, value: value / 100 }))
  return {
    earliestDate,
    globalBalance: scope.included.reduce((sum, account) => sum + cents(account.balance), 0) / 100,
    totalIncome: totalIncome / 100,
    totalExpense: totalExpense / 100,
    transactionCount: recent.length,
    recentTransactions: recent
      .sort((a, b) => day(b).localeCompare(day(a)) || b.id - a.id)
      .slice(0, 8),
    pieChartData: breakdown('expense'),
    incomePieChartData: breakdown('income')
  }
}

export function buildLocalDashboardBudgets(
  rows: Transaction[],
  budgets: BudgetsResponse,
  accounts: Account[],
  selected: string | null,
  anchor: Date,
  period: BudgetPeriod
): BudgetsResponse | null {
  const scope = accountScope(accounts, selected)
  if (!scope) return null
  const year = anchor.getFullYear()
  const month = anchor.getMonth()
  const from = toDateOnly(
    period === 'DAY'
      ? anchor
      : period === 'WEEK'
        ? startOfWeek(anchor)
        : new Date(year, period === 'YEAR' ? 0 : month, 1)
  )
  const to = toDateOnly(
    period === 'DAY'
      ? anchor
      : period === 'WEEK'
        ? endOfWeek(anchor)
        : period === 'YEAR'
          ? new Date(year, 11, 31)
          : endOfMonth(anchor)
  )
  const totals = new Map<string, number>()
  for (const row of rows) {
    const accountId = row.accountId ?? scope.main
    const date = day(row)
    if (row.type !== 'Expense' || !scope.ids.has(accountId) || date < from || date > to) continue
    const key = `${accountId}:${row.categoryId}`
    totals.set(key, (totals.get(key) ?? 0) + cents(row.amount))
  }
  const items = budgets.budgets
    .filter(budget => budget.period === period && scope.ids.has(budget.accountId ?? scope.main))
    .map(budget => {
      const amount = cents(budget.amount)
      const spent = totals.get(`${budget.accountId ?? scope.main}:${budget.categoryId}`) ?? 0
      return {
        ...budget,
        spent: spent / 100,
        remaining: (amount - spent) / 100,
        overBudget: spent > amount,
        usagePercent: amount ? Math.round((spent / amount) * 100) : 0
      }
    })
  return {
    budgets: items,
    totals: items.length
      ? [
          {
            period,
            amount: items.reduce((sum, row) => sum + cents(row.amount), 0) / 100,
            spent: items.reduce((sum, row) => sum + cents(row.spent), 0) / 100,
            overBudget: items.some(row => row.overBudget),
            count: items.length
          }
        ]
      : []
  }
}

async function dashboardSources() {
  const key = '/accounts?includeGoals=true'
  const accounts = readCache<Account[]>(key) ?? readFallbackCache<Account[]>(key)
  if (!accounts) return null
  const { readLocalTransactionSnapshot } = await import('./localTransactions')
  const snapshot = await readLocalTransactionSnapshot()
  if (!snapshot) return null
  const ids = new Set(accounts.data.map(account => account.id))
  if (snapshot.data.items.some(row => row.accountId != null && !ids.has(row.accountId))) return null
  return {
    accounts: accounts.data,
    balanceSavedAt: accounts.savedAt,
    rows: snapshot.data.items,
    savedAt: Math.min(accounts.savedAt, snapshot.savedAt)
  }
}

export async function readLocalDashboard(key: string) {
  const params = new URLSearchParams(key.split('?')[1])
  const from = params.get('from')
  const to = params.get('to')
  if (!from || !to) return null
  const source = await dashboardSources()
  if (!source) return null
  const data = buildLocalDashboard(source.rows, source.accounts, params.get('accountId'), from, to)
  return (
    data && {
      data: { ...data, balanceSavedAt: source.balanceSavedAt },
      savedAt: source.savedAt
    }
  )
}

export async function readLocalDashboardBudgets(key: string) {
  const params = new URLSearchParams(key.split('?')[1])
  const period = params.get('period')
  const anchor = parseDateOnly(params.get('today') ?? '')
  const weekStart = params.get('weekStart')
  if (
    !anchor ||
    (period !== 'DAY' && period !== 'WEEK' && period !== 'MONTH' && period !== 'YEAR') ||
    !weekStart
  )
    return null
  const catalogKey = `/budgets?weekStart=${weekStart}`
  const budgets =
    readCache<BudgetsResponse>(catalogKey) ?? readFallbackCache<BudgetsResponse>(catalogKey)
  if (!budgets) return null
  const source = await dashboardSources()
  if (!source || weekStart !== getFirstDayOfWeek()) return null
  const data = buildLocalDashboardBudgets(
    source.rows,
    budgets.data,
    source.accounts,
    params.get('accountId'),
    anchor,
    period
  )
  return data && { data, savedAt: Math.min(source.savedAt, budgets.savedAt) }
}
