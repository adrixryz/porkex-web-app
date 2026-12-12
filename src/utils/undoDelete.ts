import { stageBackground } from './backgroundSync'
import type { SyncJob } from './syncJob'
import { computed, ref, watch } from 'vue'
import { transactionTypeReviver } from './transactionTypes'
import type { Transaction } from '@/types'
import { activeWrites, getUser, isAuthenticated, syncPendingWrites, USER_CHANGE_EVENT } from './api'
import {
  enqueue,
  outboxRevision,
  ownedPending,
  withOutboxLock,
  withSendLock,
  type QueuedMutation
} from './outbox'
import { ensurePersistentStorage } from './storagePersistence'

const KEY = 'porkex_scheduled_deletes'
const LOCK = 'porkex-scheduled-deletes'
const WINDOW = 8_000
const confirmed = new Map<number, Set<number>>()
const confirmedAccountPaths = new Map<number, Set<string>>()
const accountMovementPath =
  /^\/(?:transfers\/[A-Za-z0-9_-]+|accounts\/balance-adjustments\/account%3A(?:create|edit)%3A[A-Za-z0-9_-]+)$/i
window.addEventListener('porkex-delete-confirmed', event => {
  const { userId, path } = (event as CustomEvent<{ userId: number; path: string }>).detail
  if (accountMovementPath.test(path)) {
    const paths = confirmedAccountPaths.get(userId) ?? new Set<string>()
    paths.add(path)
    confirmedAccountPaths.set(userId, paths)
    revision.value++
  }
  if (!/^\/transactions\/\d+$/.test(path)) return
  const ids = confirmed.get(userId) ?? new Set<number>()
  ids.add(Number(path.split('/')[2]))
  confirmed.set(userId, ids)
  revision.value++
})
interface ScheduledDelete {
  id: string
  userId: number
  deadline: number
  transaction?: Transaction
  operation?: { path: string; body?: string; label: string }
}
const entries = ref<ScheduledDelete[]>([])
const revision = ref(0)
const clock = ref(Date.now())
export const deleteError = ref('')
let transferring: Promise<void> | undefined
function read(): ScheduledDelete[] {
  const value: unknown = JSON.parse(localStorage.getItem(KEY) || '[]', transactionTypeReviver)
  if (
    !Array.isArray(value) ||
    !value.every(
      item =>
        item &&
        typeof item.id === 'string' &&
        Number.isInteger(item.userId) &&
        Number.isFinite(item.deadline) &&
        (Number.isInteger(item.transaction?.id) ||
          (accountMovementPath.test(item.operation?.path) &&
            typeof item.operation?.label === 'string' &&
            (item.operation.body === undefined || typeof item.operation.body === 'string')))
    )
  )
    throw new Error('Scheduled deletions could not be read. The stored copy has been preserved.')
  return value
}
function refresh() {
  revision.value++
  try {
    entries.value = read()
  } catch (error) {
    deleteError.value = (error as Error).message
  }
}
async function write(
  value: ScheduledDelete[],
  failure = 'Could not schedule the deletion on this device. The movement has been kept.'
) {
  try {
    localStorage.setItem(KEY, JSON.stringify(value))
  } catch {
    throw new Error(failure)
  }
  refresh()
  await stageBackground()
}
export const waitingDeletes = computed(() => {
  void revision.value
  const userId = isAuthenticated() ? getUser()?.id : undefined
  return entries.value.filter(item => item.userId === userId && item.deadline > clock.value)
})
export const scheduledDeletes = computed(() => {
  void revision.value
  const userId = isAuthenticated() ? getUser()?.id : undefined
  return entries.value.filter(item => item.userId === userId)
})
function deletionMutation(
  item: ScheduledDelete
): Pick<QueuedMutation, 'id' | 'method' | 'path' | 'body' | 'outcome'> {
  return {
    id: item.id,
    method: 'DELETE',
    path: item.operation?.path ?? `/transactions/${item.transaction!.id}`,
    body: item.operation
      ? (item.operation.body ?? null)
      : JSON.stringify({
          previousTransaction: {
            accountId: item.transaction!.accountId,
            amount: item.transaction!.amount,
            type: item.transaction!.type
          }
        })
  }
}
export const scheduledDeletionMutations = computed(() => {
  void revision.value
  return entries.value.map(item => ({ ...deletionMutation(item), userId: item.userId }))
})
export async function undoDelete(id: string) {
  const userId = getUser()?.id
  const clickedAt = Date.now()
  await withOutboxLock(LOCK, async () => {
    const all = read()
    const selected = all.find(
      item => item.id === id && item.userId === userId && item.deadline > clickedAt
    )
    if (!selected)
      throw new Error(
        'This deletion can no longer be undone. It has already been published or its Undo window has ended.'
      )
    await write(all.filter(item => item !== selected))
  })
}
export const hiddenTransactionIds = computed(() => {
  void revision.value
  void outboxRevision.value
  const userId = isAuthenticated() ? getUser()?.id : undefined
  if (!userId) return new Set<number>()
  const ids = [
    ...(confirmed.get(userId) ?? []),
    ...entries.value
      .filter(item => item.userId === userId && item.transaction)
      .map(item => item.transaction!.id)
  ]
  try {
    for (const operation of ownedPending(userId))
      if (operation.method === 'DELETE' && /^\/transactions\/\d+$/.test(operation.path))
        ids.push(Number(operation.path.split('/')[2]))
  } catch {
    /* The existing outbox warning reports damaged storage. */
  }
  return new Set(ids)
})
export async function scheduleDelete(transaction: Transaction) {
  return scheduleDeletion({ transaction })
}
export function scheduleAccountMovementDelete(path: string, label: string, body?: unknown) {
  if (!accountMovementPath.test(path)) throw new Error('Invalid account movement deletion.')
  return scheduleDeletion({
    operation: { path, label, ...(body ? { body: JSON.stringify(body) } : {}) }
  })
}
export function scheduledDeleteLabel(item: ScheduledDelete) {
  return (
    item.operation?.label ??
    `${item.transaction?.category?.name || 'movement'} · ${item.transaction?.amount}`
  )
}
export const hiddenAccountMovementPaths = computed(() => {
  void revision.value
  void outboxRevision.value
  const userId = isAuthenticated() ? getUser()?.id : undefined
  if (!userId) return new Set<string>()
  const paths = new Set(confirmedAccountPaths.get(userId))
  for (const item of entries.value)
    if (item.userId === userId && item.operation) paths.add(item.operation.path)
  try {
    for (const item of ownedPending(userId))
      if (item.method === 'DELETE' && accountMovementPath.test(item.path)) paths.add(item.path)
  } catch {
    /* The outbox reports damaged storage. */
  }
  return paths
})
async function scheduleDeletion(target: Pick<ScheduledDelete, 'transaction' | 'operation'>) {
  void ensurePersistentStorage()
  const userId = getUser()?.id
  if (!isAuthenticated() || !userId) throw new Error('Sign in before deleting a movement.')
  activeWrites.value++
  try {
    await withOutboxLock(LOCK, async () => {
      const all = read()
      if (
        all.some(
          item =>
            item.userId === userId &&
            (target.transaction
              ? item.transaction?.id === target.transaction.id
              : item.operation?.path === target.operation?.path)
        )
      )
        return
      const now = Date.now()
      const deadline = now + WINDOW
      const value = all.map(item =>
        item.userId === userId && item.deadline > now ? { ...item, deadline } : item
      )
      value.push({ id: crypto.randomUUID(), userId, deadline, ...target })
      await write(value)
      clock.value = now
      deleteError.value = ''
    })
  } finally {
    activeWrites.value--
  }
}
export async function undoDeletes() {
  const userId = getUser()?.id
  activeWrites.value++
  try {
    // Capture the user's intent at the click. The lock may be held by another
    // tab past the deadline, or that tab may add a new deletion meanwhile.
    const clickedAt = Date.now()
    const selected = new Set(
      read()
        .filter(item => item.userId === userId && item.deadline > clickedAt)
        .map(item => item.id)
    )
    await withOutboxLock(LOCK, async () => {
      // Re-read under the publication lock. Only still-scheduled IDs from the
      // click can be canceled; an already published DELETE is never reversed.
      await write(
        read().filter(item => item.userId !== userId || !selected.has(item.id)),
        'Could not save Undo on this device. The deletion is still pending; retry before it is sent.'
      )
      clock.value = Date.now()
      deleteError.value = ''
    })
  } finally {
    activeWrites.value--
  }
}
export async function publishScheduledDeletes() {
  if (transferring) return transferring
  const userId = getUser()?.id
  if (!isAuthenticated() || !userId) return
  transferring = withSendLock(userId, async () => {
    await withOutboxLock(LOCK, async () => {
      const all = read()
      for (const item of all.filter(
        value => value.userId === userId && value.deadline <= Date.now()
      )) {
        if (!isAuthenticated() || getUser()?.id !== userId) return
        // Copy first, remove second. A crash between keys safely repeats the
        // same queue ID; a repeated DELETE is already idempotent (404 is done).
        await enqueue({
          ...deletionMutation(item),
          userId
        })
        await write(read().filter(value => value.id !== item.id))
      }
      deleteError.value = ''
    })
  })
    .catch(error => {
      deleteError.value = (error as Error).message
      throw error
    })
    .finally(() => {
      transferring = undefined
    })
  return transferring
}
export function startUndoRecovery() {
  refresh()
  let nextAttempt = 0
  let timer: ReturnType<typeof setTimeout> | undefined
  let stopped = false
  let publishing = false
  const schedule = () => {
    clearTimeout(timer)
    timer = undefined
    clock.value = Date.now()
    if (stopped || publishing || document.visibilityState === 'hidden' || !isAuthenticated()) return
    const mine = entries.value.filter(item => item.userId === getUser()?.id)
    if (!mine.length) return
    const deadline = Math.min(...mine.map(item => item.deadline))
    timer = setTimeout(
      update,
      Math.min(2_147_483_647, Math.max(0, deadline - Date.now(), nextAttempt - Date.now()))
    )
  }
  const update = () => {
    clock.value = Date.now()
    if (stopped || publishing || document.visibilityState === 'hidden') return schedule()
    const userId = getUser()?.id
    if (
      isAuthenticated() &&
      Date.now() >= nextAttempt &&
      entries.value.some(item => item.userId === userId && item.deadline <= Date.now())
    ) {
      publishing = true
      nextAttempt = Date.now() + 5_000
      void publishScheduledDeletes()
        .then(() => syncPendingWrites())
        .catch(error => {
          deleteError.value = (error as Error).message
        })
        .finally(() => {
          publishing = false
          schedule()
        })
    } else {
      schedule()
    }
  }
  const resume = () => {
    refresh()
    update()
  }
  const stopWatching = watch(entries, schedule, { flush: 'sync' })
  window.addEventListener('storage', resume)
  window.addEventListener(USER_CHANGE_EVENT, resume)
  window.addEventListener('focus', resume)
  document.addEventListener('visibilitychange', resume)
  update()
  return () => {
    stopped = true
    clearTimeout(timer)
    stopWatching()
    window.removeEventListener('storage', resume)
    window.removeEventListener(USER_CHANGE_EVENT, resume)
    window.removeEventListener('focus', resume)
    document.removeEventListener('visibilitychange', resume)
  }
}

export function backgroundDeletions(userId: number) {
  return read()
    .filter(row => row.userId === userId)
    .map(row => ({
      ...deletionMutation(row),
      userId,
      deadline: row.deadline,
      attempts: 0,
      status: 'pending' as const,
      createdAt: row.deadline
    }))
}
export async function acceptDeletions(userId: number, scheduled: SyncJob['scheduled']) {
  const expired = new Set(scheduled.filter(row => row.deadline <= Date.now()).map(row => row.id))
  if (expired.size) await write(read().filter(row => row.userId !== userId || !expired.has(row.id)))
}
