import { stageBackground, cancelBackground } from './backgroundSync'
import { getTimeZone } from './calendar'
import type { SyncJob } from './syncJob'
import { replay, newerMovement } from './replay'
import { requiresEditStamp } from './editStamp'
import { ref } from 'vue'
import { normalizeTransactionBody } from './transactionTypes'
import { ensurePersistentStorage } from './storagePersistence'
import { categoryReferences, localCategoryId, remapCategory } from './categoryDependencies'

const KEY = 'porkex_outbox'
const STORAGE_LOCK = 'porkex-outbox-storage'

export interface QueuedMutation {
  deferredMovementEdit?: string
  timeZone?: string
  id: string
  userId: number
  method: string
  path: string
  body: string | null
  createdAt: number
  attempts: number
  status: 'pending' | 'blocked'
  lastError?: string
  outcome?: 'unknown' | 'rejected'
}

type StoredMutation = Omit<QueuedMutation, 'userId' | 'status'> & {
  userId?: number
  status?: QueuedMutation['status']
}
type NewMutation = Omit<QueuedMutation, 'createdAt' | 'attempts' | 'status'>
export interface FlushResult {
  sent: number
  stopped: 'empty' | 'network' | 'server' | 'auth' | 'blocked' | 'session' | 'more'
}

export const outboxRevision = ref(0)
export const sendingId = ref<string | null>(null)
export const pendingCount = ref(0)
export const lastFlushError = ref('')
export const firstBlockedMutation = ref<QueuedMutation | null>(null)
let currentUserId: number | null = null

function readAll(): StoredMutation[] {
  const raw = localStorage.getItem(KEY)
  if (!raw) return []
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Pending changes could not be read. The stored copy has been preserved.')
  }
  if (
    !Array.isArray(parsed) ||
    !parsed.every(
      item =>
        item &&
        typeof item.id === 'string' &&
        typeof item.method === 'string' &&
        typeof item.path === 'string' &&
        (item.body === null || typeof item.body === 'string') &&
        (item.deferredMovementEdit === undefined ||
          typeof item.deferredMovementEdit === 'string') &&
        Number.isFinite(item.createdAt) &&
        Number.isFinite(item.attempts) &&
        (item.userId === undefined || Number.isInteger(item.userId)) &&
        (item.status === undefined || ['pending', 'blocked'].includes(item.status))
    )
  ) {
    throw new Error('Pending changes are damaged. The stored copy has been preserved.')
  }
  return (parsed as StoredMutation[]).map(item => ({
    ...item,
    body: item.body === null ? null : normalizeTransactionBody(item.body)
  }))
}

async function writeAll(items: StoredMutation[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(items))
  } catch {
    throw new Error('Could not save the change on this device. Keep this form open and try again.')
  }
  refreshPendingCount()
  await stageBackground()
}

export function ownedPending(userId: number) {
  return readAll().filter(item => item.userId === userId)
}

/** A damaged queue must not prevent the user from viewing cached catalogs. */
export function pendingForDisplay(userId: number) {
  try {
    return ownedPending(userId)
  } catch (error) {
    lastFlushError.value = (error as Error).message
    return []
  }
}

export function refreshPendingCount() {
  outboxRevision.value++
  try {
    const items = readAll()
    const mine = items.filter(item => item.userId === currentUserId)
    pendingCount.value = mine.length
    firstBlockedMutation.value =
      (mine.find(item => item.status === 'blocked') as QueuedMutation | undefined) ?? null
    if (firstBlockedMutation.value) {
      lastFlushError.value =
        firstBlockedMutation.value.lastError ?? 'A pending change needs attention.'
    } else if (items.some(item => item.userId === undefined)) {
      lastFlushError.value =
        'Older pending changes need the original account to be verified online.'
    }
  } catch (error) {
    lastFlushError.value = (error as Error).message
  }
}

export function setOutboxUser(userId: number | null) {
  currentUserId = userId
  lastFlushError.value = ''
  refreshPendingCount()
}

export async function withOutboxLock<T>(name: string, task: () => Promise<T>): Promise<T> {
  if (!navigator.locks?.request) {
    throw new Error(
      'Safe saving is unavailable in this browser. Use an updated browser over HTTPS.'
    )
  }
  return navigator.locks.request(name, task)
}

export function withSendLock<T>(userId: number, task: () => Promise<T>) {
  return withOutboxLock(`porkex-outbox-send-${userId}`, task)
}

export async function enqueue(mutation: NewMutation) {
  void ensurePersistentStorage()
  await withOutboxLock(STORAGE_LOCK, async () => {
    const items = readAll()
    if (items.some(item => item.id === mutation.id)) return
    const references = categoryReferences(mutation)
    for (const id of references) {
      const mine = items.filter(item => item.userId === mutation.userId)
      if (
        !mine.some(item => isCategoryCreate(item) && localCategoryId(item.id) === id) ||
        mine.some(item => item.method === 'DELETE' && item.path === `/categories/${id}`)
      )
        throw new Error('This category changed. Select the category again.')
      if (mutation.method === 'DELETE' && hasCategoryDependents(mine, id))
        throw new Error('Move or discard the changes using this category before deleting it.')
    }
    await writeAll([
      ...items,
      {
        ...mutation,
        createdAt: Date.now(),
        attempts: mutation.outcome === 'unknown' ? 1 : 0,
        status: 'pending'
      }
    ])
  })
}

export function hasLegacyOutbox(): boolean {
  return readAll().some(item => item.userId === undefined)
}

/** Only call after the server has verified the account that owned the old session. */
export async function claimLegacyOutbox(userId: number) {
  await withOutboxLock(STORAGE_LOCK, async () => {
    await writeAll(
      readAll().map(item =>
        item.userId === undefined ? { ...item, userId, status: item.status ?? 'pending' } : item
      )
    )
  })
}

async function updateItem(
  id: string,
  update: (item: StoredMutation) => StoredMutation | null,
  revising = false
) {
  await withOutboxLock(STORAGE_LOCK, async () => {
    const items = readAll().flatMap(item => (item.id === id ? (update(item) ?? []) : item))
    const revised = revising && items.find(item => item.id === id)
    if (revised) {
      // An older draft may now use a category created later. Only its creation is a prerequisite.
      for (const reference of categoryReferences(revised)) {
        const creation = items.find(
          item =>
            item.userId === revised.userId &&
            isCategoryCreate(item) &&
            localCategoryId(item.id) === reference
        )
        if (!creation) throw new Error('This category changed. Select the category again.')
        if (items.indexOf(creation) > items.indexOf(revised)) {
          items.splice(items.indexOf(creation), 1)
          items.splice(items.indexOf(revised), 0, creation)
        }
      }
    }
    await writeAll(items)
  })
}

function isCategoryCreate(item: Pick<QueuedMutation, 'method' | 'path'>) {
  return item.method === 'POST' && item.path === '/categories'
}

function hasCategoryDependents(items: StoredMutation[], id: number) {
  return items.some(
    item =>
      item.path !== '/categories/order' &&
      item.path !== `/categories/${id}` &&
      categoryReferences(item).includes(id)
  )
}

/** Commit the ID substitution and removal as a single queue change, even across tabs. */
export async function settleCategory(id: string, response: Response) {
  const data = await response
    .clone()
    .json()
    .catch(() => null)
  const serverId = data?.id
  const localId = localCategoryId(id)
  return withOutboxLock(STORAGE_LOCK, async () => {
    const items = readAll()
    const creation = items.find(item => item.id === id && isCategoryCreate(item))
    if (!creation) return true
    const userId = creation.userId
    const mine = items.filter(item => item.userId === userId)
    if (!response.ok && !mine.some(item => categoryReferences(item).includes(localId))) {
      await writeAll(items.filter(item => item !== creation))
      return true
    }
    if (!response.ok || !Number.isSafeInteger(serverId) || serverId <= 0) {
      creation.status = 'blocked'
      creation.lastError =
        data?.error || 'The server did not return the category ID. Retry to finish syncing.'
      if (!response.ok) creation.outcome = 'rejected'
      await writeAll(items)
      return false
    }
    await writeAll(
      items
        .filter(item => item !== creation)
        .map(item => (item.userId === userId ? remapCategory(item, localId, serverId) : item))
    )
    if (currentUserId === userId)
      window.dispatchEvent(
        new CustomEvent('porkex-category-resolved', { detail: { localId, serverId } })
      )
    return true
  })
}

/** The caller holds the account send lock and has received a definitive response. */
export function blockNewerEdit(id: string) {
  return updateItem(id, item => ({
    ...item,
    status: 'blocked',
    outcome: 'rejected',
    lastError: newerMovement
  }))
}
export function settleInitialWrite(id: string) {
  return updateItem(id, () => null)
}

export async function retryFirstBlocked() {
  const item = firstBlockedMutation.value
  if (!item || item.userId !== currentUserId) return
  await withSendLock(item.userId, async () => {
    await withOutboxLock(STORAGE_LOCK, async () => {
      if (currentUserId !== item.userId) throw new Error('The session changed.')
      const all = readAll()
      const stored = all.find(value => value.id === item.id && value.userId === item.userId)
      if (!stored) return
      let body = stored.body
      if (requiresEditStamp(stored.method, stored.path) && body) {
        const payload = JSON.parse(body) as Record<string, unknown>
        if (!payload.mutationId || !payload.editedAt) {
          if (
            !window.confirm(
              'This older edit has no original save time. Apply it now as a new edit?'
            )
          )
            return
          body = JSON.stringify({
            ...payload,
            mutationId: crypto.randomUUID(),
            editedAt: new Date().toISOString()
          })
        }
      }
      // A restore queued behind an archived-account rejection is its prerequisite.
      // Only an explicit Retry may move these state-only repairs ahead of the blocker.
      const restores =
        stored.lastError === 'Restore the archived account before changing its balance.'
          ? all.slice(all.indexOf(stored) + 1).filter(value => {
              if (
                value.userId !== item.userId ||
                value.status !== 'pending' ||
                value.method !== 'PUT' ||
                !/^\/accounts\/[A-Za-z0-9_-]+$/.test(value.path)
              )
                return false
              try {
                const patch = JSON.parse(value.body ?? '{}')
                return (
                  patch?.archived === false &&
                  typeof patch.mutationId === 'string' &&
                  typeof patch.editedAt === 'string' &&
                  Object.keys(patch).every(key =>
                    ['archived', 'mutationId', 'editedAt'].includes(key)
                  )
                )
              } catch {
                return false
              }
            })
          : []
      const remaining = all.filter(value => !restores.includes(value))
      const index = remaining.indexOf(stored)
      remaining.splice(index, 1, ...restores, {
        ...stored,
        body,
        status: 'pending',
        lastError: undefined
      })
      await writeAll(remaining)
    })
    lastFlushError.value = ''
  })
}

/** The caller must obtain the user's explicit confirmation before discarding. */
export async function discardFirstBlocked() {
  const item = firstBlockedMutation.value
  if (!item || item.userId !== currentUserId) return
  await discardPending(item.id)
  lastFlushError.value = ''
}

/** Explicit data removal only; signing out must never call this. */
export async function clearOutbox() {
  await withOutboxLock(STORAGE_LOCK, async () => {
    localStorage.removeItem(KEY)
    cancelBackground()
    pendingCount.value = 0
    firstBlockedMutation.value = null
    lastFlushError.value = ''
  })
}

/** Caller owns the send lock. Queue mutations use their own short storage lock. */
export async function drainOutbox(
  userId: number,
  send: (mutation: QueuedMutation) => Promise<Response>,
  canSend: () => boolean = () => true,
  maxSent = Infinity
): Promise<FlushResult> {
  const result = await replay(
    {
      next: () => readAll().find(item => item.userId === userId) as QueuedMutation | undefined,
      update: (id, fn) => updateItem(id, item => fn(item as QueuedMutation)),
      settleCategory,
      sendingId,
      lastFlushError
    },
    send,
    canSend,
    maxSent
  )
  if (result.stopped === 'blocked') refreshPendingCount()
  return result
}

/** Queue edits must never change a payload that may already have reached the server. */
export async function revisePending(id: string, body: string) {
  const userId = currentUserId
  if (userId === null) throw new Error('Sign in to manage pending changes.')
  await withSendLock(userId, () =>
    updateItem(
      id,
      item => {
        if (item.userId !== currentUserId || item.userId !== userId)
          throw new Error('The session changed.')
        if (item.outcome === 'unknown' || (item.attempts > 0 && item.outcome !== 'rejected')) {
          if (
            item.method !== 'POST' ||
            item.path !== '/transactions' ||
            !JSON.parse(item.body ?? '{}').clientId
          )
            throw new Error('Retry the original change before editing: its outcome is unknown.')
          return {
            ...item,
            deferredMovementEdit: JSON.stringify({
              ...JSON.parse(body),
              mutationId: crypto.randomUUID(),
              editedAt: new Date().toISOString()
            })
          }
        }
        if (item.method === 'DELETE') throw new Error('Deletions cannot be edited.')
        const restamped =
          requiresEditStamp(item.method, item.path) &&
          (body !== item.body || item.lastError === newerMovement)
        if (restamped) {
          body = JSON.stringify({
            ...JSON.parse(body),
            mutationId: crypto.randomUUID(),
            editedAt: new Date().toISOString()
          })
        }
        return {
          ...item,
          body,
          deferredMovementEdit: undefined,
          ...(restamped && item.timeZone ? { timeZone: getTimeZone() } : {}),
          status: 'pending',
          lastError: undefined
        }
      },
      true
    )
  )
}

export async function retryPending(id: string) {
  if (firstBlockedMutation.value?.id === id) return retryFirstBlocked()
  const userId = currentUserId
  if (userId === null) return
  await withSendLock(userId, () =>
    updateItem(id, item =>
      item.userId === currentUserId && item.userId === userId
        ? { ...item, status: 'pending', lastError: undefined }
        : item
    )
  )
}

/** Keep later operations in place: their references must be resolved explicitly. */
export async function discardPending(id: string, unsentOnly = false) {
  const userId = currentUserId
  if (userId === null) return
  await withSendLock(userId, async () => {
    await withOutboxLock(STORAGE_LOCK, async () => {
      if (currentUserId !== userId) throw new Error('The session changed.')
      const all = readAll()
      const item = all.find(value => value.id === id && value.userId === userId)
      if (unsentOnly && (!item || item.attempts || item.outcome === 'unknown'))
        throw new Error('This category changed. Select the category again.')
      if (!item) return
      if (isCategoryCreate(item)) {
        const localId = localCategoryId(item.id)
        if (
          hasCategoryDependents(
            all.filter(value => value.userId === userId),
            localId
          )
        )
          throw new Error('Move or discard the changes using this category before deleting it.')
        await writeAll(
          all.filter(value => {
            if (value.userId !== userId) return true
            if (value === item || value.path === `/categories/${localId}`) return false
            if (value.path === '/categories/order' && categoryReferences(value).includes(localId)) {
              const payload = JSON.parse(value.body!)
              payload.ids = payload.ids.filter((id: number) => id !== localId)
              if (!payload.ids.length) return false
              value.body = JSON.stringify(payload)
            }
            return true
          })
        )
        return
      }
      let body: Record<string, unknown> = {}
      try {
        body = item.body ? JSON.parse(item.body) : {}
      } catch {
        if (
          all.some(
            value =>
              value.userId === userId && value.createdAt >= item.createdAt && value.id !== item.id
          )
        )
          throw new Error('Discard later changes first because this payload cannot be read.')
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) body = {}
      const reference = body.id ?? body.clientId
      if (
        item.method === 'POST' &&
        reference &&
        all.some(
          value =>
            value.id !== id &&
            value.userId === userId &&
            (value.body?.includes(String(reference)) || value.path.includes(String(reference)))
        )
      )
        throw new Error('Discard dependent changes first, then discard this creation.')
      await writeAll(all.filter(value => value !== item))
    })
  })
}

export function flushOutbox(
  send: (mutation: QueuedMutation) => Promise<Response>,
  userId = currentUserId,
  canSend: () => boolean = () => true
): Promise<FlushResult> {
  if (userId === null) return Promise.resolve({ sent: 0, stopped: 'session' })
  return withSendLock(userId, () => drainOutbox(userId, send, canSend))
}

refreshPendingCount()
if (typeof window !== 'undefined') {
  window.addEventListener('storage', event => {
    if (event.key === KEY || event.key === null) refreshPendingCount()
  })
}

/** The send, scheduled-delete and storage locks are held by the caller. */
export async function acceptBackground(job: SyncJob, applyCopy: () => Promise<boolean>) {
  const rows = readAll()
  const originals = new Map(job.original.map(item => [item.id, item]))
  const scheduled = new Set(job.scheduled.map(item => item.id))
  for (const op of job.original) {
    if (scheduled.has(op.id)) continue
    const stored = rows.find(row => row.userId === job.userId && row.id === op.id)
    if (
      !stored ||
      stored.body !== op.body ||
      stored.path !== op.path ||
      stored.method !== op.method ||
      stored.deferredMovementEdit !== op.deferredMovementEdit ||
      stored.status !== op.status
    )
      return false
  }
  if (!(await applyCopy())) return false
  let kept = rows.filter(item => item.userId !== job.userId || !originals.has(item.id))
  for (const [localId, serverId] of job.mappings ?? []) {
    kept = kept.map(item =>
      item.userId === job.userId ? remapCategory(item, localId, serverId) : item
    )
  }
  await writeAll([...job.queue, ...kept])
  for (const [localId, serverId] of job.mappings ?? [])
    window.dispatchEvent(
      new CustomEvent('porkex-category-resolved', { detail: { localId, serverId } })
    )
  if (!firstBlockedMutation.value) lastFlushError.value = ''
  return true
}
