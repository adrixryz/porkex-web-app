import { expect, it } from 'vite-plus/test'
import type { Transaction } from '@/types'
import { calculateLocalAnalytics, type AnalyticsLedger } from './localAnalytics'

it('calculates offline account and total trends with dated adjustments and transfers', () => {
  const ledger: AnalyticsLedger = {
    accounts: [
      { id: 'main-1', isMain: true, isGoal: false, openingBalance: 10_000 },
      { id: 'cash', isMain: false, isGoal: false, openingBalance: 3_000 }
    ],
    adjustments: [
      { accountId: 'main-1', effectiveDate: '2026-10-01', balance: 10_000, previousBalance: 0 },
      { accountId: 'cash', effectiveDate: '2026-11-02', balance: 3_000, previousBalance: 0 }
    ],
    transfers: [{ sourceId: 'main-1', destinationId: 'cash', date: '2026-11-03', amount: 500 }]
  }
  const category = {
    id: 1,
    name: 'Food',
    type: 'Expense',
    color: '#000000',
    userId: 1,
    transactionCount: 0,
    total: 0,
    allTimeCount: 0,
    budgetCount: 0,
    recurringCount: 0
  } as const
  const buildExpense = (
    id: number,
    day: string,
    accountId: string | null,
    amount: number
  ): Transaction => ({
    id,
    amount,
    accountId,
    description: '',
    date: `${day}T00:00:00Z`,
    createdAt: `${day}T00:00:00Z`,
    categoryId: 1,
    userId: 1,
    category,
    recurringId: null,
    type: 'Expense'
  })
  const rows = [
    buildExpense(1, '2026-10-02', null, 10),
    buildExpense(2, '2026-11-03', null, 12),
    buildExpense(3, '2026-11-04', 'cash', 2)
  ]
  const cash = calculateLocalAnalytics(rows, ledger, '2026-11-04', 2, 3, 'cash')!
  expect(cash.trendData.map(point => point.balance)).toEqual([30, 35, 33])
  expect(cash.topCategories).toEqual([{ name: 'Food', color: '#000000', value: 2, percent: 100 }])
  const total = calculateLocalAnalytics(rows, ledger, '2026-11-04', 2, 3)!
  expect(total.trendData.map(point => point.balance)).toEqual([120, 108, 106])
  expect(total.monthlyData.map(point => point.expense)).toEqual([10, 14])
  expect(total.insights.expenseChangePercent).toBe(40)
  const main = calculateLocalAnalytics(rows, ledger, '2026-11-04', 2, 3, 'main-1')!
  expect(main.trendData.map(point => point.balance)).toEqual([90, 73, 73])
  expect(calculateLocalAnalytics(rows, ledger, '2026-11-04', 2, 3, 'missing')).toBeNull()
})
