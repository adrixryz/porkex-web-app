import { computed } from 'vue'
import { t } from '@/i18n'
import { getUser } from '@/utils/api'
import { outboxRevision, pendingForDisplay, type QueuedMutation } from '@/utils/outbox'
import type { TxType } from '@/types'
import { parseMoneyInput } from '@/utils/moneyInput'

export const pendingActivity = computed(() => {
  void outboxRevision.value
  const userId = getUser()?.id
  return userId ? pendingForDisplay(userId).map(item => ({ ...item, userId })) : []
})

export function pendingMovement(
  item: Pick<QueuedMutation, 'method' | 'path' | 'body' | 'deferredMovementEdit'>
) {
  if (
    !(item.method === 'POST' && item.path === '/transactions') &&
    !(item.method === 'PUT' && /^\/transactions\/\d+$/.test(item.path))
  )
    return null

  try {
    const body = JSON.parse(item.deferredMovementEdit ?? item.body ?? '{}')
    const amount = parseMoneyInput(body.amount)
    if (
      (body.type !== 'Income' && body.type !== 'Expense') ||
      amount === null ||
      amount <= 0 ||
      typeof body.date !== 'string'
    )
      return null
    return {
      type: body.type as TxType,
      amount,
      date: body.date as string,
      accountId: typeof body.accountId === 'string' ? body.accountId : null,
      clientId: typeof body.clientId === 'string' ? body.clientId : null,
      categoryId: Number(body.categoryId),
      tagIds: Array.isArray(body.tagIds)
        ? body.tagIds.filter((id: unknown): id is string => typeof id === 'string')
        : [],
      description: String(body.comment ?? body.description ?? '')
    }
  } catch {
    return null
  }
}

const actions: Record<string, string> = { POST: 'Create', PUT: 'Update', DELETE: 'Delete' }
const resources: Record<string, string> = {
  transactions: 'movement',
  accounts: 'account',
  transfers: 'transfer',
  goals: 'savings goal',
  favorites: 'favorite',
  recurring: 'recurring rule',
  categories: 'category',
  budgets: 'budget',
  tags: 'tag',
  profile: 'profile'
}

export function describePendingActivity(
  item: Pick<QueuedMutation, 'method' | 'path' | 'body' | 'deferredMovementEdit'>
) {
  let label = ''
  try {
    const payload = item.deferredMovementEdit ?? item.body
    const body = payload ? JSON.parse(payload) : null
    const text = body?.name || body?.comment || body?.description
    if (typeof text === 'string') label = text
  } catch {
    /* Keep unreadable payloads available for recovery. */
  }
  const action = t(actions[item.method] ?? item.method)
  const resource = t(resources[item.path.split('/')[1] ?? ''] ?? 'change')
  return label ? `${action} ${resource} · ${label}` : `${action} ${resource}`
}

// A later balance read could already include a write whose response was lost.
export function canProjectCreate(
  operation: Pick<QueuedMutation, 'method' | 'attempts' | 'createdAt'> & {
    status?: QueuedMutation['status']
  },
  savedAt: number
) {
  return (
    operation.method === 'POST' &&
    operation.status !== 'blocked' &&
    (operation.attempts === 0 || operation.createdAt > savedAt)
  )
}
