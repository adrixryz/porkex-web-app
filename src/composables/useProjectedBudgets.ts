import { computed, type Ref } from 'vue'
import type { Account, Budget, BudgetPeriod, BudgetsResponse } from '@/types'
import { readCache, readFallbackCache } from '@/utils/cache'
import { getFirstDayOfWeek } from '@/utils/preferences'
import { buildLocalDashboardBudgets } from '@/utils/localDashboard'
import { currentTransactionSnapshot, readLocalTransactionSnapshot } from '@/utils/localTransactions'
import { cachedCategories, catalogChanges } from './useProjectedCatalog'
import { localMovementChanges, pendingTransactions, projectedCreates } from './pendingTransactions'
import { pendingActivity } from './usePendingActivity'

/** Keep the confirmed response untouched. The same projection drives both budget views. */
export function useProjectedBudgets(options: {
  data: Ref<BudgetsResponse>
  savedAt: Readonly<Ref<number>>
  accounts: Readonly<Ref<Account[]>>
  period: Readonly<Ref<BudgetPeriod>>
  anchor: () => Date
  dashboardAccount?: () => string
}) {
  if (!currentTransactionSnapshot()) void readLocalTransactionSnapshot().catch(() => null)

  return computed(() => {
    const period = options.period.value
    const anchor = options.anchor()
    const savedAt = options.savedAt.value
    const selected = options.dashboardAccount?.()
    const accounts = options.accounts.value
    const base = options.data.value.budgets
    const filtered = base.filter(b => b.period === period)
    const main = accounts.find(a => a.isMain)?.id
    if (!main) return filtered
    const changes = catalogChanges('budgets', savedAt)
    const key = '/budgets?weekStart=' + getFirstDayOfWeek()
    // A pending edit can move a budget from a different cycle into this one.
    const otherCycles =
      selected &&
      (changes.length || pendingActivity.value.some(item => item.path.startsWith('/accounts')))
        ? ((readCache<BudgetsResponse>(key) ?? readFallbackCache<BudgetsResponse>(key))?.data
            .budgets ?? [])
        : []
    const rows = new Map([...otherCycles, ...base].map(b => [b.id, b]))
    const recalculated = new Set<number>()
    for (const { op, id, body } of changes) {
      if (op.method === 'DELETE') {
        rows.delete(id)
        continue
      }
      const previous = rows.get(id)
      const accountId = body.accountId ?? previous?.accountId ?? main
      const categoryId = body.categoryId ?? previous?.categoryId
      const category = previous?.category ?? cachedCategories().find(c => c.id === categoryId)
      if (!category || (!previous && id > 0)) continue
      if (!previous || previous.period !== body.period) recalculated.add(id)
      const amount = Number(body.amount)
      rows.set(id, {
        id,
        category,
        categoryId,
        accountId,
        account: accounts.find(a => a.id === accountId),
        period: body.period,
        amount,
        spent: previous?.spent ?? 0,
        remaining: amount,
        usagePercent: 0,
        overBudget: false
      })
    }
    const source: BudgetsResponse = { budgets: [...rows.values()], totals: [] }
    // Exclusions apply exclusively to the Dashboard Total, never to Budgets.
    const scope = selected
      ? accounts
      : accounts.map(a => ({ ...a, excludeFromTotalBalance: false }))
    const account = selected && selected !== 'global' ? selected : null
    const local = currentTransactionSnapshot()
    const movements = localMovementChanges.value
    if (local && (movements || recalculated.size || local.savedAt >= savedAt)) {
      const history = buildLocalDashboardBudgets(
        movements?.items ?? local.data.items,
        source,
        scope,
        account,
        anchor,
        period
      )
      if (history) return history.budgets
    }

    // A cached budget response can outlive the full movement snapshot.
    const additions = pendingActivity.value.length
      ? projectedCreates(
          pendingTransactions({ accounts, query: 'type=Expense', confirmed: [] }),
          savedAt
        )
      : []
    if (!changes.length && !additions.length) return filtered
    const deltas = buildLocalDashboardBudgets(additions, source, scope, account, anchor, period)
    if (!deltas) return filtered
    return deltas.budgets.map((delta): Budget => {
      const spent =
        Math.round(delta.spent * 100) +
        (recalculated.has(delta.id) ? 0 : Math.round(rows.get(delta.id)!.spent * 100))
      const amount = Math.round(delta.amount * 100)
      return {
        ...delta,
        spent: spent / 100,
        remaining: (amount - spent) / 100,
        usagePercent: amount ? Math.round((spent * 100) / amount) : 0,
        overBudget: spent > amount
      }
    })
  })
}
