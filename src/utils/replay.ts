import type { QueuedMutation, FlushResult } from './outbox'
import { requiresEditStamp } from './editStamp'

/** Use the original identifiers on every attempt, including a worker restart. */
export function replayBody(mutation: QueuedMutation) {
  const { method, path, body } = mutation
  if (requiresEditStamp(method, path)) {
    const payload = JSON.parse(body ?? '{}')
    if (!payload.mutationId || !payload.editedAt) return undefined
  }
  if (method === 'POST' && ['/categories', '/budgets'].includes(path) && body) {
    const parsed = JSON.parse(body)
    if (!parsed.clientId) return JSON.stringify({ ...parsed, clientId: mutation.id })
  }
  return body
}

export function missingStamp() {
  return new Response(
    JSON.stringify({
      error:
        'This older edit has no original save time. Retry explicitly to apply it as a new edit, or discard it.'
    }),
    { status: 428 }
  )
}

export const newerMovement =
  'A newer edit exists on the server. Edit your change to apply it again or discard it to keep the server version.'
export async function checkConflict(path: string, method: string, response: Response) {
  if (response.ok && method === 'PUT' && /^\/transactions\/\d+$/.test(path)) {
    const data = await response
      .clone()
      .json()
      .catch(() => null)
    if (data?.syncStatus === 'superseded')
      return new Response(JSON.stringify({ error: newerMovement }), { status: 409 })
  }
  return response
}

export async function replay(
  driver: {
    next: () => QueuedMutation | undefined
    update: (id: string, fn: (item: QueuedMutation) => QueuedMutation | null) => Promise<void>
    settleCategory: (id: string, response: Response) => Promise<boolean>
    sendingId: { value: string | null }
    lastFlushError: { value: string }
  },
  send: (mutation: QueuedMutation) => Promise<Response>,
  canSend: () => boolean = () => true,
  maxSent = Infinity
): Promise<FlushResult> {
  const { update: updateItem, settleCategory, sendingId, lastFlushError } = driver
  let sent = 0
  while (canSend()) {
    const item = driver.next()
    if (!item) {
      lastFlushError.value = ''
      return { sent, stopped: 'empty' }
    }
    if (sent >= maxSent) return { sent, stopped: 'more' }
    if (item.status === 'blocked') {
      return { sent, stopped: 'blocked' }
    }
    let response: Response
    try {
      sendingId.value = item.id
      response = await send(item)
    } catch {
      lastFlushError.value = 'Could not reach the server. Your pending changes are still saved.'
      await updateItem(item.id, stored => ({
        ...stored,
        attempts: stored.attempts + 1,
        outcome: 'unknown',
        lastError: lastFlushError.value
      }))
      return { sent, stopped: canSend() ? 'network' : 'session' }
    } finally {
      sendingId.value = null
    }
    if (response.ok || (item.method === 'DELETE' && response.status === 404)) {
      if (item.method === 'POST' && item.path === '/categories') {
        if (!(await settleCategory(item.id, response))) return { sent, stopped: 'blocked' }
      } else if (
        item.deferredMovementEdit &&
        item.method === 'POST' &&
        item.path === '/transactions'
      ) {
        const original = await response.json().catch(() => null)
        if (!Number.isSafeInteger(original?.id) || original.id <= 0) {
          const message = 'The server did not return the movement ID. Retry to finish the edit.'
          await updateItem(item.id, stored => ({
            ...stored,
            status: 'blocked',
            lastError: message
          }))
          return { sent, stopped: 'blocked' }
        }
        await updateItem(item.id, stored => ({
          ...stored,
          path: `/transactions/${original.id}`,
          method: 'PUT',
          body: JSON.stringify({
            ...JSON.parse(item.deferredMovementEdit!),
            originalClientId: JSON.parse(item.body ?? '{}').clientId,
            previousTransaction: {
              accountId: original.accountId,
              amount: original.amount,
              type: original.type
            }
          }),
          deferredMovementEdit: undefined,
          attempts: 0,
          outcome: undefined,
          lastError: undefined
        }))
      } else await updateItem(item.id, () => null)
      sent += 1
      continue
    }
    if (response.status === 401) {
      lastFlushError.value = 'Sign in to the same account to send your saved changes.'
      await updateItem(item.id, stored => ({
        ...stored,
        attempts: stored.attempts + 1,
        lastError: lastFlushError.value
      }))
      return { sent, stopped: 'auth' }
    }
    if (
      response.status >= 400 &&
      response.status < 500 &&
      ![408, 425, 429].includes(response.status)
    ) {
      const data = (await response.json().catch(() => null)) as { error?: string } | null
      const message = data?.error || `The server rejected a pending change (${response.status}).`
      await updateItem(item.id, stored => ({
        ...stored,
        attempts: stored.attempts + 1,
        status: 'blocked',
        // Replaying a movement creation looks up the same clientId before validating.
        // A validation rejection therefore permits correcting its unsaved payload.
        outcome:
          stored.outcome === 'unknown' &&
          message !== newerMovement &&
          !(
            item.path === '/transactions' &&
            item.method === 'POST' &&
            [400, 409, 422].includes(response.status) &&
            JSON.parse(item.body ?? '{}')?.clientId
          )
            ? 'unknown'
            : 'rejected',
        lastError: message
      }))
      return { sent, stopped: 'blocked' }
    }
    lastFlushError.value = 'The server could not save a change yet. It remains on this device.'
    await updateItem(item.id, stored => ({
      ...stored,
      attempts: stored.attempts + 1,
      outcome: 'unknown',
      lastError: lastFlushError.value
    }))
    return { sent, stopped: 'server' }
  }
  return { sent, stopped: 'session' }
}
