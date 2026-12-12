import { localRecurrences } from './useProjectedCatalog'
import { canProjectCreate, pendingMovement } from './usePendingActivity'
import { computed, ref } from 'vue'
import { useAsyncData } from './useAsyncData'
import { fetchJson, getUser, getSessionIdentity } from '@/utils/api'
import { outboxRevision, pendingForDisplay } from '@/utils/outbox'
import { scheduledDeletionMutations } from '@/utils/undoDelete'
import type { Account } from '@/types'
import { cacheRevision, writeCache } from '@/utils/cache'

const accountOrderRevision = ref(0)

function accountOrderKey(goals: boolean) {
  const id = getUser()?.id
  if (id === undefined) return null
  return (goals ? 'porkex_goal_order_' : 'porkex_account_order_') + id
}

export function saveAccountOrder(ids: string[], options: { goals?: boolean } = {}) {
  const key = accountOrderKey(options.goals === true)
  if (!key) throw new Error('Sign in to save your account order.')
  localStorage.setItem(key, JSON.stringify(ids))
  accountOrderRevision.value++
}

function orderPositions(goals: boolean) {
  const key = accountOrderKey(goals)
  try {
    const saved: unknown = key ? JSON.parse(localStorage.getItem(key) ?? '[]') : []
    const ids = Array.isArray(saved)
      ? saved.filter((id): id is string => typeof id === 'string')
      : []
    return new Map(ids.map((id, index) => [id, index]))
  } catch {
    return new Map<string, number>()
  }
}

function sortAccounts<T extends Account>(rows: T[]): T[] {
  void accountOrderRevision.value
  const accounts = orderPositions(false)
  const goals = orderPositions(true)
  return rows.sort((a, b) => {
    if (a.isMain !== b.isMain) return a.isMain ? -1 : 1
    if (a.isGoal !== b.isGoal) return Number(a.isGoal) - Number(b.isGoal)
    const order = a.isGoal ? goals : accounts
    return (
      (order.get(a.id) ?? Number.MAX_SAFE_INTEGER) - (order.get(b.id) ?? Number.MAX_SAFE_INTEGER)
    )
  })
}

const inFlight = new Map<string, Promise<Account[]>>()
export function fetchAccountCatalog(): Promise<Account[]> {
  const identity = getSessionIdentity()
  const revision = cacheRevision()
  const key = JSON.stringify([identity, revision])
  const current = inFlight.get(key)
  if (current) return current
  const request = fetchJson<Account[]>('/accounts?includeGoals=true')
    .then(rows => {
      if (getSessionIdentity() === identity && revision === cacheRevision())
        writeCache('/accounts?includeGoals=true', rows)
      return rows
    })
    .finally(() => {
      if (inFlight.get(key) === request) inFlight.delete(key)
    })
  inFlight.set(key, request)
  return request
}

export function useAccounts(options: { includeGoals?: boolean } = {}) {
  const url = options.includeGoals ? '/accounts?includeGoals=true' : '/accounts'
  const query = useAsyncData<Account[]>(
    () =>
      fetchAccountCatalog().then(rows =>
        options.includeGoals ? rows : rows.filter(row => !row.isGoal)
      ),
    [],
    {
      cacheKey: url
    }
  )
  const accounts = computed(() => {
    void outboxRevision.value
    const userId = getUser()?.id
    const confirmedAccounts = new Map(query.data.value.map(row => [row.id, row]))
    const rows = new Map(query.data.value.map(row => [row.id, { ...row }]))
    const queued = userId ? pendingForDisplay(userId) : []
    const queuedIds = new Set(queued.map(operation => operation.id))
    const pending = [
      ...queued,
      ...scheduledDeletionMutations.value.filter(
        operation => operation.userId === userId && !queuedIds.has(operation.id)
      )
    ]
    const unknown = new Set<string>()
    const projectedCreates = new Set<string>()
    const movements = new Map<string, Record<string, unknown>>()
    const transfers = new Map<string, Record<string, unknown>>()
    const mainId = query.data.value.find(row => row.isMain)?.id ?? `main-${userId}`
    const markUnknown = (ids: string[]) => {
      for (const id of ids.length ? ids : rows.keys()) unknown.add(id)
    }
    const add = (id: string, cents: number) => {
      const row = rows.get(id)
      if (row) row.balance = (Math.round(row.balance * 100) + cents) / 100
    }
    const movementEffect = (value: Record<string, unknown>, direction: number) => {
      const amount = Number(value.amount)
      if (!Number.isFinite(amount) || !['Income', 'Expense'].includes(String(value.type))) {
        markUnknown([String(value.accountId ?? mainId)])
        return
      }
      add(
        String(value.accountId ?? mainId),
        direction * (value.type === 'Income' ? 1 : -1) * Math.round(amount * 100)
      )
    }
    const transferEffect = (value: Record<string, unknown>, direction: number) => {
      const cents = Math.round(Number(value.amount) * 100)
      if (!Number.isFinite(cents)) {
        markUnknown([value.sourceId, value.destinationId].filter(Boolean).map(String))
        return
      }
      add(String(value.sourceId), -direction * cents)
      add(String(value.destinationId), direction * cents)
    }
    for (const operation of pending) {
      if ('status' in operation && operation.status === 'blocked') continue
      const predatesSave = 'createdAt' in operation && query.savedAt.value < operation.createdAt

      let body: Record<string, unknown>
      try {
        body = JSON.parse(operation.body || '{}')
        if (!body || typeof body !== 'object' || Array.isArray(body)) continue
      } catch {
        continue
      }
      const stable =
        operation.method === 'POST'
          ? (body.id ?? body.clientId)
          : operation.method === 'DELETE'
            ? operation.id
            : body.mutationId
      const uncertain = operation.outcome === 'unknown' && !(predatesSave && stable)
      if (/^\/(accounts|goals)(?:\/[^/]+)?$/.test(operation.path)) {
        const isGoal = operation.path.startsWith('/goals')
        if (isGoal && !options.includeGoals) continue
        const id = String(
          operation.method === 'POST' ? (body.id ?? body.clientId) : operation.path.split('/')[2]
        )
        if (operation.method === 'POST' && confirmedAccounts.has(id)) continue
        if (uncertain) unknown.add(id)
        if (operation.method === 'DELETE') {
          rows.delete(id)
          continue
        }
        if (operation.method === 'POST') {
          rows.set(id, {
            ...body,
            id,
            userId: userId!,
            name: String(body.name ?? ''),
            isMain: false,
            isGoal,
            archived: false,
            excludeFromTotalBalance: body.excludeFromTotalBalance === true,
            openingBalance: isGoal ? 0 : Number(body.openingBalance || 0),
            balance: isGoal ? 0 : Number(body.openingBalance || 0),
            targetAmount: isGoal ? Number(body.targetAmount) : null
          })
        } else {
          const row = rows.get(id)
          if (!row) continue
          if (typeof body.name === 'string') row.name = body.name
          if (typeof body.excludeFromTotalBalance === 'boolean')
            row.excludeFromTotalBalance = body.excludeFromTotalBalance
          if (typeof body.archived === 'boolean') {
            row.archived = body.archived
            row.pendingArchive = body.archived ? 'archive' : 'restore'
          }
          if (body.targetAmount !== undefined) row.targetAmount = Number(body.targetAmount)
          if (body.balance !== undefined) {
            row.openingBalance += Number(body.balance) - row.balance
            row.balance = Number(body.balance)
          } else if (body.openingBalance !== undefined) {
            row.balance += Number(body.openingBalance) - row.openingBalance
            row.openingBalance = Number(body.openingBalance)
          }
        }
        continue
      }
      const movement = /^\/transactions(?:\/\d+)?$/.test(operation.path)
      const transfer = /^\/transfers(?:\/[^/]+)?$/.test(operation.path)
      if (!movement && !transfer) {
        if (operation.path.startsWith('/accounts/balance-adjustments/')) {
          const original = body.previousAdjustment as Record<string, unknown> | undefined
          const accountId = typeof original?.accountId === 'string' ? original.accountId : undefined
          if (
            operation.method === 'DELETE' &&
            operation.outcome !== 'unknown' &&
            accountId &&
            typeof original?.balance === 'number' &&
            typeof original.previousBalance === 'number' &&
            Number.isFinite(original.balance) &&
            Number.isFinite(original.previousBalance)
          ) {
            add(
              accountId,
              Math.round(original.previousBalance * 100) - Math.round(original.balance * 100)
            )
          } else markUnknown(accountId ? [accountId] : [])
        }
        continue
      }
      if (movement && operation.method === 'POST' && 'attempts' in operation) {
        const row = pendingMovement(operation)
        if (row?.clientId && canProjectCreate(operation, query.savedAt.value)) {
          if (projectedCreates.has(row.clientId)) continue
          projectedCreates.add(row.clientId)
          movementEffect(row, 1)
          continue
        }
      }
      const key = operation.path
      const known = movement ? movements : transfers
      const original =
        operation.method === 'POST'
          ? undefined
          : (known.get(key) ??
            (body[movement ? 'previousTransaction' : 'previousTransfer'] as
              | Record<string, unknown>
              | undefined))
      const affected = movement
        ? [body.accountId ?? mainId, original?.accountId ?? (original ? mainId : undefined)]
        : [body.sourceId, body.destinationId, original?.sourceId, original?.destinationId]
      if (operation.method !== 'POST' && !original) {
        markUnknown([])
        continue
      }
      if (uncertain) {
        markUnknown(affected.filter(Boolean).map(String))
        continue
      }
      const apply = movement ? movementEffect : transferEffect
      if (original) apply(original, -1)
      if (operation.method !== 'DELETE') {
        apply(body, 1)
        known.set(key, body)
      } else known.delete(key)
    }
    for (const tx of localRecurrences.value)
      add(tx.accountId ?? mainId, Math.round(tx.amount * 100) * (tx.type === 'Income' ? 1 : -1))
    return sortAccounts(
      [...rows.values()].map(row => {
        const confirmed = confirmedAccounts.get(row.id)?.balance ?? 0
        const pendingDelta = Math.round(row.balance * 100) - Math.round(confirmed * 100)
        const pendingBalanceUnknown = unknown.has(row.id)
        return {
          ...row,
          balance: confirmed,
          pendingBalanceDelta: pendingDelta / 100,
          pendingBalanceUnknown,
          projectedBalance: pendingBalanceUnknown
            ? undefined
            : (Math.round(confirmed * 100) + pendingDelta) / 100
        }
      })
    )
  })
  return {
    ...query,
    accounts,
    activeAccounts: computed(() => accounts.value.filter(row => !row.archived))
  }
}
