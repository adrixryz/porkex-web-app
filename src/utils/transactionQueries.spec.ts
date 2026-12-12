import { describe, expect, it } from 'vite-plus/test'
import type { Category, Transaction } from '@/types'
import { queryLocalTransactions } from './transactionQueries'

const category: Category = {
  id: 4,
  name: 'Travel',
  type: 'Expense',
  color: null,
  userId: 1,
  transactionCount: 0,
  total: 0,
  allTimeCount: 0,
  budgetCount: 0,
  recurringCount: 0
}
const downtown = { id: 'downtown', name: 'Downtown', position: 0 }

function row(id: number, day: string, properties: Partial<Transaction> = {}): Transaction {
  const date = `${day}T00:00:00.000Z`
  return {
    id,
    date,
    createdAt: date,
    amount: 0.1,
    type: 'Expense',
    description: 'Morning bus',
    accountId: 'main-1',
    category,
    categoryId: category.id,
    userId: 1,
    recurringId: null,
    tags: [downtown],
    ...properties
  }
}

const transactions = [
  row(1, '2025-04-15', { accountId: null }),
  row(2, '2025-05-02', { amount: 0.2 }),
  row(3, '2025-05-02', { amount: 0.1, accountId: null }),
  row(4, '2025-05-03', { accountId: 'savings' }),
  row(5, '2025-05-04', { tags: [] }),
  row(6, '2025-05-05', { amount: 0.07 }),
  row(7, '2025-05-06', { type: 'Income' })
]

describe('local transaction queries', () => {
  it('combines filters, includes legacy Main rows and totals the complete window in cents', () => {
    const filters = new URLSearchParams({
      from: '2025-05-01',
      to: '2025-05-31',
      accountId: 'main-1',
      type: 'Expense',
      categoryId: '4',
      tagId: downtown.id,
      min: '0.10',
      max: '0.20',
      search: 'TRAVEL',
      sortBy: 'amount',
      order: 'asc',
      page: '1',
      perPage: '1'
    })
    const first = queryLocalTransactions(transactions, filters, 'main-1')
    expect(first).toMatchObject({
      items: [{ id: 3 }],
      total: 2,
      totalAmount: 0.3,
      totalPages: 2,
      earliestDate: '2025-04-15'
    })
    filters.set('page', '99')
    expect(queryLocalTransactions(transactions, filters, 'main-1')).toMatchObject({
      page: 2,
      items: [{ id: 2 }]
    })
  })

  it('uses SQL LIKE wildcard and case semantics and breaks date ties by insertion ID', () => {
    const filters = new URLSearchParams({
      from: '2025-05-02',
      to: '2025-05-02',
      search: 'm_rning%BUS',
      page: '1',
      perPage: '2'
    })
    expect(
      queryLocalTransactions(transactions, filters, 'main-1').items.map(row => row.id)
    ).toEqual([3, 2])
    filters.set('search', 'bus.')
    expect(queryLocalTransactions(transactions, filters, 'main-1')).toMatchObject({
      total: 0,
      totalAmount: 0,
      earliestDate: null
    })
  })
  it('sorts and paginates local and confirmed movements together on the same calendar day', () => {
    const rows = [row(5, '2025-05-02'), row(-1, '2025-05-02', { date: '2025-05-02', amount: 7 })]
    const query = new URLSearchParams('perPage=1')
    expect(queryLocalTransactions(rows, query, 'main-1')).toMatchObject({
      items: [{ id: -1 }],
      totalPages: 2,
      totalAmount: 7.1
    })
    query.set('order', 'asc')
    query.set('sortBy', 'amount')
    expect(queryLocalTransactions(rows, query, 'main-1').items[0]?.id).toBe(5)
  })
})
