import type { AnalyticsResponse, Transaction } from '@/types'

export interface AnalyticsLedger {
  accounts: { id: string; isMain: boolean; isGoal: boolean; openingBalance: number }[]
  adjustments: {
    accountId: string
    effectiveDate: string
    balance: number
    previousBalance: number
  }[]
  transfers: { sourceId: string; destinationId: string; date: string; amount: number }[]
}

const DAY_MS = 86_400_000
const dayKey = (date: Date) => date.toISOString().slice(0, 10)

export function calculateLocalAnalytics(
  transactions: readonly Transaction[],
  ledger: AnalyticsLedger,
  today: string,
  months: number,
  days: number,
  accountId?: string | null
): AnalyticsResponse | null {
  const account = accountId
    ? ledger.accounts.find(row => row.id === accountId && !row.isGoal)
    : null
  if (accountId && !account) return null
  const mainId = ledger.accounts.find(row => row.isMain)?.id
  const end = new Date(`${today}T00:00:00Z`)
  const trendStart = end.getTime() - (days - 1) * DAY_MS
  const trendStartDay = dayKey(new Date(trendStart))
  const buckets = Array.from({ length: months }, (_, index) => {
    const date = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - months + 1 + index, 1))
    return { date, key: dayKey(date).slice(0, 7), income: 0, expense: 0 }
  })
  const monthBuckets = new Map(buckets.map(bucket => [bucket.key, bucket]))
  const current = buckets.at(-1)!
  const previous = buckets.at(-2)
  const netByDay = new Map<string, number>()
  let balance = ledger.accounts.reduce(
    (sum, row) => sum + (!accountId || row.id === accountId ? row.openingBalance : 0),
    0
  )
  const addNet = (date: string, cents: number) => {
    const day = date.slice(0, 10)
    if (day > today) return
    if (day < trendStartDay) balance += cents
    else netByDay.set(day, (netByDay.get(day) ?? 0) + cents)
  }
  for (const row of ledger.adjustments) {
    if (accountId && row.accountId !== accountId) continue
    const delta = row.balance - row.previousBalance
    balance -= delta
    addNet(row.effectiveDate, delta)
  }
  if (accountId) {
    for (const row of ledger.transfers) {
      if (row.sourceId === accountId) addNet(row.date, -row.amount)
      if (row.destinationId === accountId) addNet(row.date, row.amount)
    }
  }
  const categories = new Map<
    number,
    { name: string; color: string; current: number; previous: number }
  >()
  for (const row of transactions) {
    if (accountId && (row.accountId ?? mainId) !== accountId) continue
    const day = row.date.slice(0, 10)
    if (day > today) continue
    const income = row.type === 'Income'
    const cents = Math.round(row.amount * 100)
    addNet(day, income ? cents : -cents)
    const bucket = monthBuckets.get(day.slice(0, 7))
    if (!bucket) continue
    bucket[income ? 'income' : 'expense'] += cents
    if (income || (bucket !== current && bucket !== previous)) continue
    const category = categories.get(row.categoryId) ?? {
      name: row.category?.name || 'Uncategorized',
      color: row.category?.color || '#5F6368',
      current: 0,
      previous: 0
    }
    category[bucket === current ? 'current' : 'previous'] += cents
    categories.set(row.categoryId, category)
  }
  const asCurrency = (cents: number) => Math.round(cents) / 100
  const monthLabel = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    year: '2-digit',
    timeZone: 'UTC'
  })
  const dayLabel = new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC'
  })
  const monthlyData = buckets.map(({ date, income, expense }, index) => {
    const window = buckets.slice(Math.max(0, index - 2), index + 1)
    return {
      month: monthLabel.format(date),
      monthStart: dayKey(date),
      income: asCurrency(income),
      expense: asCurrency(expense),
      net: asCurrency(income - expense),
      avgExpense: asCurrency(
        window.reduce((sum, bucket) => sum + bucket.expense, 0) / window.length
      )
    }
  })
  const trendData = Array.from({ length: days }, (_, index) => {
    const date = new Date(trendStart + index * DAY_MS)
    const dateKey = dayKey(date)
    balance += netByDay.get(dateKey) ?? 0
    return { date: dayLabel.format(date), dateKey, balance: asCurrency(balance) }
  })
  const lastExpense = previous?.expense ?? 0
  const orderedCategories = [...categories.values()].sort((a, b) => b.current - a.current)
  return {
    range: { months, days },
    monthlyData,
    trendData,
    topCategories: orderedCategories
      .filter(row => row.current > 0)
      .map(row => ({
        name: row.name,
        color: row.color,
        value: asCurrency(row.current),
        percent: Math.round((row.current / current.expense) * 100)
      })),
    categoryComparison: orderedCategories.slice(0, 8).map(row => ({
      name: row.name,
      color: row.color,
      current: asCurrency(row.current),
      previous: asCurrency(row.previous),
      changePercent: row.previous
        ? Math.round(((row.current - row.previous) / row.previous) * 100)
        : row.current > 0
          ? 100
          : 0
    })),
    insights: {
      currentMonthIncome: asCurrency(current.income),
      currentMonthExpense: asCurrency(current.expense),
      lastMonthExpense: asCurrency(lastExpense),
      expenseChangePercent: lastExpense
        ? Math.round(((current.expense - lastExpense) / lastExpense) * 100)
        : previous && current.expense > 0
          ? null
          : 0,
      avgDailyExpense: asCurrency(current.expense / end.getUTCDate()),
      savingsRate: current.income
        ? Math.round(((current.income - current.expense) / current.income) * 100)
        : 0
    }
  }
}
