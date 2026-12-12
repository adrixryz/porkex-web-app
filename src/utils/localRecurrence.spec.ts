import { it, expect } from 'vite-plus/test'
import type { Account, RecurringRule } from '@/types'
import { initialNextDate, throughHeaders } from './recurrenceSchedule'
import { recurrenceProjection } from './localRecurrence'

it.each([
  ['DAY', '2026-12-13'],
  ['WEEK', '2026-12-19'],
  ['MONTH', '2027-01-12'],
  ['YEAR', '2027-12-12']
])('excludes the creation day for %s', (frequency, expected) => {
  expect(initialNextDate('2026-12-12', frequency, 1, '2026-12-12')).toBe(expected)
  expect(initialNextDate('2026-12-13', frequency, 1, '2026-12-12')).toBe('2026-12-13')
})
it('keeps the anchor after short months and leap years', () => {
  expect(initialNextDate('2026-01-31', 'MONTH', 1, '2026-02-28')).toBe('2026-03-31')
  expect(initialNextDate('2024-02-29', 'YEAR', 1, '2027-02-28')).toBe('2028-02-29')
  expect(initialNextDate('2026-12-12', 'WEEK', 2, '2026-12-12')).toBe('2026-12-26')
})
const accounts: Account[] = [
  {
    id: 'main-1',
    name: 'Main',
    userId: 1,
    isMain: true,
    archived: false,
    openingBalance: 0,
    balance: 0
  }
]
function rule(id: number, type: 'Income' | 'Expense'): RecurringRule {
  return {
    id,
    userId: 1,
    type,
    amount: type === 'Income' ? 10 : 7,
    categoryId: id,
    category: null,
    description: type,
    frequency: 'DAY',
    interval: 1,
    startDate: '2026-12-12',
    nextDate: '2026-12-12',
    endDate: null,
    active: true,
    createdAt: '',
    updatedAt: ''
  }
}
it('orders each local day, keeps past amounts after edits and preserves rows after deletion', () => {
  const projected = recurrenceProjection(accounts, [], [], '2026-12-14')
  const rules = new Map([
    [1, rule(1, 'Expense')],
    [2, rule(2, 'Income')]
  ])
  projected.advance(rules, '2026-12-12')
  rules.get(1)!.amount = 9
  projected.advance(rules, '2026-12-13')
  rules.delete(1)
  projected.advance(rules, '2026-12-14')
  expect(projected.generated.map(row => row.amount)).toEqual([10, 7, 10, 9, 10])
  expect(accounts[0]!.balance).toBe(0)
  const refreshed = recurrenceProjection(accounts, [], projected.generated, '2026-12-12')
  refreshed.advance(new Map([[2, rule(2, 'Income')]]), '2026-12-12')
  expect(refreshed.generated).toHaveLength(0)
})
it('leaves unfunded expenses due and uses exact-date exceptions only once', () => {
  const projected = recurrenceProjection(accounts, [], [], '2026-12-13')
  const expense = rule(1, 'Expense')
  const rules = new Map([[1, expense]])
  projected.advance(rules, '2026-12-12')
  expect(expense.nextDate).toBe('2026-12-12')
  const income = rule(2, 'Income')
  income.nextException = {
    date: '2026-12-12',
    categoryId: 2,
    amount: 11,
    comment: 'bonus',
    tags: []
  }
  rules.set(2, income)
  projected.advance(rules, '2026-12-13')
  expect(projected.generated.map(row => row.amount)).toEqual([11, 7, 10, 7])
})
it('holds the profile probe at the oldest queued change', () => {
  const queue = ['2026-12-12', '2026-12-13'].map(effectiveDay => ({
    path: '/recurring/8',
    body: JSON.stringify({ effectiveDay })
  }))
  expect(throughHeaders(queue)).toEqual({ 'X-Porkex-Through-Day': '2026-12-12' })
  expect(throughHeaders([])).toEqual({})
})
