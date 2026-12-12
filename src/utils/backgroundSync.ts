import { apiBase, backgroundReady, syncJob, syncTag, type SyncJob } from './syncJob'
import {
  acceptBackground,
  ownedPending,
  hasLegacyOutbox,
  withSendLock,
  withOutboxLock,
  type QueuedMutation
} from './outbox'
import { recordConfirmedWrite } from './syncStatus'
import { getTimeZone } from './calendar'

const enabled = () =>
  typeof indexedDB !== 'undefined' && !!navigator.serviceWorker && !!navigator.locks
let staged = false
let refreshVersion: string | undefined
let restoring = false
let previous = Promise.resolve()
type SyncRegistration = ServiceWorkerRegistration & {
  sync?: { register(tag: string): Promise<void> }
}

let registration: SyncRegistration | undefined
function notify() {
  if (!staged || !enabled()) return
  const wake = (registration: SyncRegistration) => {
    if (!staged) return
    registration.active?.postMessage({ type: syncTag })
    void registration.sync?.register(syncTag).catch(() => {})
  }
  // pagehide may be the last task before Chrome destroys the document.
  // Deliver the message synchronously when an active worker is already known.
  if (registration?.active) wake(registration)
  else {
    navigator.serviceWorker.controller?.postMessage({ type: syncTag })
    void navigator.serviceWorker.ready
      .then(value => {
        registration = value
        wake(value)
      })
      .catch(() => {})
  }
}

export function cancelBackground() {
  if (!enabled()) return
  staged = false
  refreshVersion = undefined
  previous = previous
    .then(() => syncJob(null))
    .then(() => {})
    .catch(() => {})
}

export function stageBackground(refresh = false) {
  if (!enabled() || restoring) return Promise.resolve()
  previous = previous
    .then(async () => {
      const token = localStorage.getItem('porkex_token')
      const userId = JSON.parse(localStorage.getItem('porkex_user') ?? 'null')?.id
      if (!token || !Number.isInteger(userId)) return
      if (hasLegacyOutbox()) return
      const queue = ownedPending(userId) as QueuedMutation[]
      const { backgroundDeletions } = await import('./undoDelete')
      const scheduled = backgroundDeletions(userId).filter(
        row => !queue.some(op => op.id === row.id)
      )
      if (token !== localStorage.getItem('porkex_token')) return
      staged = !!(queue.length || scheduled.length || refresh)
      refreshVersion = undefined
      if (!staged) {
        await syncJob(null)
        return
      }
      const job: SyncJob = {
        timeZone: getTimeZone(),
        version: crypto.randomUUID(),
        api: apiBase,
        token,
        userId,
        original: queue,
        queue,
        scheduled
      }
      await syncJob(job)
      if (!queue.length && !scheduled.length) refreshVersion = job.version
      notify()
    })
    .catch(() => {
      /* Keep the original local outbox if the browser denies worker storage. */
    })
  return previous
}

// Drop an upload-free job after the page itself downloaded the latest data.
export function finishForegroundRefresh() {
  const version = refreshVersion
  if (!version || !enabled()) return
  refreshVersion = undefined
  staged = false
  void syncJob(null, version).catch(() => {})
}

export async function receiveBackground() {
  if (!enabled() || !localStorage.getItem('porkex_token')) return
  const userId = JSON.parse(localStorage.getItem('porkex_user') ?? 'null')?.id
  if (!userId) return
  const job = await syncJob()
  if (!job || job.userId !== userId || job.api !== apiBase) return
  if (!job.completed) {
    if (!job.original.length && !job.scheduled.length) refreshVersion = job.version
    staged = true
    return
  }
  await withSendLock(userId, () =>
    withOutboxLock('porkex-scheduled-deletes', () =>
      withOutboxLock('porkex-outbox-storage', async () => {
        const current = await syncJob()
        if (!current || current.version !== job.version) return
        const token = localStorage.getItem('porkex_token')
        const valid = () =>
          !!token &&
          token === localStorage.getItem('porkex_token') &&
          JSON.parse(localStorage.getItem('porkex_user') ?? 'null')?.id === userId
        if (!valid() || (current.token && current.token !== token)) return
        restoring = true
        try {
          const { acceptDeletions } = await import('./undoDelete')
          const { acceptWorkingCopy } = await import('./offlineWarmup')
          if (!valid()) return
          const accepted = await acceptBackground(current, async () => {
            if (current.copy) await acceptWorkingCopy(current.copy, valid)
            return valid()
          })
          if (!accepted) return
          if (current.original.some(op => !current.queue.some(item => item.id === op.id)))
            recordConfirmedWrite(userId)
          await acceptDeletions(
            userId,
            current.scheduled.filter(row => current.original.some(op => op.id === row.id))
          )
          await syncJob(null, current.version)
          staged = false
          const { requestRevalidation } = await import('./revalidation')
          requestRevalidation()
        } finally {
          restoring = false
        }
      })
    )
  )
}

export async function prepareBackground() {
  if (!enabled()) return
  void navigator.serviceWorker.ready
    .then(value => {
      registration = value
    })
    .catch(() => {})
  const receive = () => {
    if (!document.hidden) void receiveBackground().catch(() => {})
  }
  navigator.serviceWorker.addEventListener('message', event => {
    if (event.data === backgroundReady) receive()
  })
  window.addEventListener('pagehide', notify)
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) notify()
    else receive()
  })
  window.addEventListener('pageshow', receive)
  await receiveBackground().catch(() => {})
  if (
    (localStorage.getItem('porkex_outbox')?.length ?? 0) > 2 ||
    (localStorage.getItem('porkex_scheduled_deletes')?.length ?? 0) > 2
  )
    await stageBackground()
}
