import type { Account, Category, RecurringRule, Transaction } from '@/types'
import { initialNextDate } from './recurrenceSchedule'

// Derived movements never enter the outbox. They disappear as the matching
// (recurringId, calendar day) is committed by the server.
export function recurrenceProjection(
  accounts: Account[],
  categories: Category[],
  history: Transaction[],
  today: string
) {
  const balances = new Map(accounts.map(a => [a.id, Math.round(a.balance * 100)]))
  const main = accounts.find(a => a.isMain)?.id
  const generated: Transaction[] = []
  let existing: Set<string> | undefined
  function advance(rules: Map<number, RecurringRule>, through: string) {
    const limit = through < today ? through : today
    const due = [...rules.values()].filter(
      r => r.active && r.nextDate && r.nextDate.slice(0, 10) <= limit && r.interval > 0
    )
    if (!due.length) return
    existing ??= new Set(
      history.filter(tx => tx.recurringId).map(tx => tx.recurringId + ':' + tx.date.slice(0, 10))
    )
    while (due.length) {
      due.sort(
        (a, b) =>
          a.nextDate.slice(0, 10).localeCompare(b.nextDate.slice(0, 10)) ||
          Number(b.type === 'Income') - Number(a.type === 'Income') ||
          Number(a.id < 0) - Number(b.id < 0) ||
          (a.id > 0 ? a.id - b.id : a.createdAt.localeCompare(b.createdAt))
      )
      const rule = due.shift()!
      const day = rule.nextDate.slice(0, 10)
      const end = rule.endDate?.slice(0, 10)
      if (end && day > end) {
        rule.active = false
        continue
      }
      const accountId = rule.accountId ?? main
      if (!accountId || !balances.has(accountId)) continue
      const override = rule.nextException?.date.slice(0, 10) === day ? rule.nextException : null
      const amount = override?.amount ?? rule.amount
      const key = rule.id + ':' + day
      if (!existing.has(key)) {
        const cents = Math.round(amount * 100)
        const balance = balances.get(accountId)!
        if (rule.type === 'Expense' && balance < cents) continue
        balances.set(accountId, balance + (rule.type === 'Income' ? cents : -cents))
        const categoryId = override?.categoryId ?? rule.categoryId
        generated.push({
          id: -1000000000 + generated.length,
          recurringId: rule.id,
          userId: rule.userId,
          accountId,
          account: accounts.find(a => a.id === accountId),
          type: rule.type,
          amount,
          categoryId,
          category: categories.find(c => c.id === categoryId) ?? null,
          tags: override?.tags ?? rule.tags,
          description: override?.comment ?? rule.description,
          date: day,
          createdAt: day + 'T00:00:00.000Z'
        })
        existing.add(key)
      }
      rule.nextException = null
      const next = initialNextDate(rule.startDate, rule.frequency, rule.interval, day)
      if (next <= day) continue
      rule.nextDate = next
      rule.active = !end || next <= end
      if (rule.active && next <= limit) due.push(rule)
    }
  }
  return { generated, advance }
}
