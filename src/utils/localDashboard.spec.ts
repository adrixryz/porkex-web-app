import { expect, it } from 'vite-plus/test'
import type { Account, Budget, Category, Transaction } from '@/types'
import { buildLocalDashboard, buildLocalDashboardBudgets } from './localDashboard'

const main: Account = {
  id: 'main-1',
  userId: 1,
  name: 'Main',
  openingBalance: 0,
  balance: 12.34,
  isMain: true,
  archived: false
}
const cash: Account = {
  ...main,
  id: 'cash',
  name: 'Cash',
  balance: 56.78,
  isMain: false,
  excludeFromTotalBalance: true
}
const food: Category = {
  id: 1,
  userId: 1,
  name: 'Food',
  type: 'Expense',
  color: null,
  transactionCount: 0,
  total: 0,
  allTimeCount: 0,
  budgetCount: 0,
  recurringCount: 0
}
function transaction(
  id: number,
  date: string,
  amount: number,
  accountId: string | null
): Transaction {
  return {
    id,
    accountId,
    userId: 1,
    date: date + 'T00:00:00.000Z',
    createdAt: date + 'T12:00:00.000Z',
    amount,
    description: '',
    type: 'Expense',
    categoryId: food.id,
    category: food,
    recurringId: null
  }
}

it('computes arbitrary downloaded Dashboard periods for Total and individually selected accounts', () => {
  const rows = [
    transaction(1, '2026-01-01', 4, null),
    transaction(2, '2026-09-10', 0.1, null),
    transaction(3, '2026-09-10', 0.2, main.id),
    transaction(4, '2026-09-10', 2, cash.id)
  ]
  const total = buildLocalDashboard(rows, [main, cash], null, '2026-09-01', '2026-09-30')!
  expect(total).toMatchObject({
    earliestDate: '2026-01-01',
    globalBalance: 12.34,
    totalExpense: 0.3,
    transactionCount: 2,
    pieChartData: [{ label: 'Food', color: '#ccc', value: 0.3 }]
  })
  expect(total.recentTransactions.map(row => row.id)).toEqual([3, 2])
  expect(
    buildLocalDashboard(rows, [main, cash], cash.id, '2026-09-01', '2026-09-30')
  ).toMatchObject({
    globalBalance: 56.78,
    totalExpense: 2,
    transactionCount: 1,
    recentTransactions: [{ id: 4 }]
  })
})

it('recomputes historical budget progress with the same Dashboard account inclusion', () => {
  const budget: Budget = {
    id: 1,
    accountId: main.id,
    categoryId: food.id,
    amount: 10,
    spent: 7,
    remaining: 3,
    usagePercent: 70,
    overBudget: false,
    period: 'MONTH',
    category: food
  }
  const budgets = { budgets: [budget, { ...budget, id: 2, accountId: cash.id }], totals: [] }
  const rows = [
    transaction(1, '2026-09-01', 0.1, null),
    transaction(2, '2026-09-30', 0.2, main.id),
    transaction(3, '2026-10-01', 8, main.id),
    transaction(4, '2026-09-15', 12, cash.id)
  ]
  const anchor = new Date(2026, 8, 10)
  expect(
    buildLocalDashboardBudgets(rows, budgets, [main, cash], null, anchor, 'MONTH')
  ).toMatchObject({
    budgets: [{ id: 1, spent: 0.3, remaining: 9.7, usagePercent: 3, overBudget: false }],
    totals: [{ amount: 10, spent: 0.3, count: 1 }]
  })
  expect(
    buildLocalDashboardBudgets(rows, budgets, [main, cash], cash.id, anchor, 'MONTH')
  ).toMatchObject({
    budgets: [{ id: 2, spent: 12, remaining: -2, usagePercent: 120, overBudget: true }],
    totals: [{ amount: 10, spent: 12, count: 1, overBudget: true }]
  })
})

it('counts only the selected calendar day and account for daily budgets', () => {
  const budget: Budget = {
    id: 1,
    categoryId: food.id,
    accountId: main.id,
    amount: 10,
    spent: 0,
    remaining: 10,
    usagePercent: 0,
    overBudget: false,
    period: 'DAY',
    category: food
  }
  const rows = [
    transaction(1, '2026-09-09', 3, main.id),
    transaction(-1, '2026-09-10', 4, main.id),
    transaction(2, '2026-09-10', 5, cash.id),
    transaction(3, '2026-09-11', 6, main.id)
  ]
  const result = buildLocalDashboardBudgets(
    rows,
    { budgets: [budget], totals: [] },
    [main, cash],
    main.id,
    new Date(2026, 8, 10),
    'DAY'
  )
  expect(result?.budgets).toMatchObject([{ spent: 4, remaining: 6, usagePercent: 40 }])
})
