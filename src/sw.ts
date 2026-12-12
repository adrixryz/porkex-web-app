import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute
} from 'workbox-precaching'
import { registerRoute, NavigationRoute } from 'workbox-routing'
import { dayInZone, DEFAULT_TIME_ZONE, isTimeZone } from './utils/timeZone'
import {
  apiBase,
  backgroundReady,
  syncJob,
  syncTag,
  workingRequests,
  type SyncJob,
  type WorkingCopy
} from './utils/syncJob'
import { replay, replayBody, missingStamp, checkConflict } from './utils/replay'
import { localCategoryId, remapCategory } from './utils/categoryDependencies'

type Client = { visibilityState: string; postMessage: (message: string) => void }
type WorkerEvent = Event & {
  tag?: string
  data?: { type?: string }
  waitUntil: (value: Promise<unknown>) => void
}
declare const self: {
  __WB_MANIFEST: { url: string; revision: string | null }[]
  clients: {
    matchAll: (options: { type: 'window'; includeUncontrolled: true }) => Promise<Client[]>
  }
  skipWaiting: () => Promise<void>
  addEventListener: (type: string, listener: (event: WorkerEvent) => void) => void
}
precacheAndRoute(self.__WB_MANIFEST)
cleanupOutdatedCaches()
registerRoute(
  new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/(api|auth)(\/|$)/] })
)

const clients = () => self.clients.matchAll({ type: 'window', includeUncontrolled: true })
const foreground = async () => (await clients()).some(page => page.visibilityState === 'visible')
const delay = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
function request(
  job: SyncJob,
  path: string,
  method = 'GET',
  body?: string | null,
  timeZone = job.timeZone ?? DEFAULT_TIME_ZONE
) {
  if (job.api !== apiBase || !job.token || !/^\/[a-z]/.test(path))
    throw new Error('Invalid sync request')
  return fetch(apiBase + path, {
    method,
    ...(body == null ? {} : { body }),
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(method === 'GET' ? 40000 : 10000),
    headers: {
      Authorization: 'Bearer ' + job.token,
      'Content-Type': 'application/json',
      'X-Porkex-Time-Zone': timeZone
    }
  })
}
async function read(job: SyncJob, path: string) {
  const response = await request(job, path)
  if (!response.ok) throw new Error('Refresh failed')
  return response.json()
}
async function download(job: SyncJob): Promise<WorkingCopy> {
  const savedAt = Date.now()
  const profile = await read(job, '/profile')
  if (profile.id !== job.userId) throw new Error('Session changed')
  const zone = isTimeZone(profile.timeZone) ? profile.timeZone : (job.timeZone ?? DEFAULT_TIME_ZONE)
  const today = dayInZone(zone, new Date(savedAt))
  const [accounts, transactions, entries] = await Promise.all([
    read(job, '/accounts?includeGoals=true'),
    read(job, '/transactions/local'),
    Promise.all(
      workingRequests(today, profile.firstDayOfWeek ?? 'MONDAY').map(async ({ key, url }) => [
        key,
        await read(job, url)
      ])
    )
  ])
  if (!Array.isArray(accounts) || !Array.isArray(transactions.items) || !transactions.ledger)
    throw new Error('Incomplete working copy')
  return { savedAt, accounts, profile, transactions, catalogs: Object.fromEntries(entries) }
}

/** A version check prevents a late response replacing a newer edit or a logout. */
async function run() {
  let job = await syncJob()
  if (!job || job.completed || !job.token || job.api !== apiBase || (await foreground())) return
  const version = job.version
  const probe = await request(job, '/profile')
  if (probe.status === 401 || probe.status === 403) {
    await syncJob(null, version)
    return
  }
  if (!probe.ok) throw new Error('Waiting for server')
  if ((await probe.json()).id !== job.userId) {
    await syncJob(null, version)
    return
  }
  while (true) {
    const current = await syncJob()
    if (current?.version !== version || current.completed || (await foreground())) return
    job = current
    if (!job.queue.length && job.scheduled.length) {
      const wait = Math.max(...job.scheduled.map(item => item.deadline)) - Date.now()
      if (wait > 0) {
        await delay(Math.min(wait, 8000))
        continue
      }
    }
    if ((!job.queue.length && !job.scheduled.length) || job.queue[0]?.status === 'blocked') break
    const userId = job.userId
    const result = await navigator.locks.request('porkex-outbox-send-' + userId, async () => {
      const task = await syncJob()
      if (task?.version !== version || (await foreground())) return
      if (!task.queue.length)
        task.queue.push(
          ...task.scheduled.filter(
            row => row.deadline <= Date.now() && !task.original.some(op => op.id === row.id)
          )
        )
      if (!task.queue.length) return 'done'
      const op = task.queue[0]!
      if (op.userId !== userId) return
      const result = await replay(
        {
          next: () => task.queue[0],
          sendingId: { value: null },
          lastFlushError: { value: '' },
          update: async (id, fn) => {
            task.queue = task.queue.flatMap(row => (row.id === id ? (fn(row) ?? []) : row))
          },
          settleCategory: async (id, response) => {
            const serverId = (await response.json().catch(() => null))?.id
            if (!Number.isSafeInteger(serverId) || serverId <= 0) {
              task.queue[0] = { ...op, status: 'blocked' }
              task.queue[0].lastError =
                'The server did not return the category ID. Retry to finish syncing.'
              return false
            }
            const localId = localCategoryId(id)
            ;(task.mappings ??= []).push([localId, serverId])
            task.queue = task.queue
              .filter(row => row.id !== id)
              .map(row => remapCategory(row, localId, serverId))
            return true
          }
        },
        async item => {
          const body = replayBody(item)
          if (body === undefined) return missingStamp()
          return checkConflict(
            item.path,
            item.method,
            await request(task, item.path, item.method, body, item.timeZone)
          )
        },
        () => true,
        1
      )
      if (task.scheduled.some(item => item.id === op.id)) task.original.push(op)
      if (result.stopped === 'auth') {
        await syncJob(null, version)
        return
      }
      if (!(await syncJob(task, version))) return
      if (['network', 'server'].includes(result.stopped)) throw new Error('Waiting for server')
      return result.stopped
    })
    if (!result) return
    if (result === 'done' || result === 'blocked') break
  }
  const latest = await syncJob()
  if (latest?.version !== version) return
  const copy = await download(latest)
  if (await foreground()) return
  if (await syncJob({ ...latest, copy, completed: true, token: '' }, version))
    for (const client of await clients()) client.postMessage(backgroundReady)
}

let running: Promise<void> | undefined
function wake() {
  return (running ??= (async () => {
    // Allow a closing client to disappear before deciding who owns replay.
    await delay(300)
    // Closing a PWA can suppress pagehide. Keep this event alive briefly while the
    // foreground request finishes, without sending a second request from the worker.
    for (const wait of [600, 1200, 2500]) {
      if (!(await foreground())) break
      await delay(wait)
    }
    for (const wait of [0, 1500, 5000, 15000]) {
      if (wait) await delay(wait)
      try {
        await run()
        return
      } catch (error) {
        if (wait === 15000) throw error
      }
    }
  })().finally(() => {
    running = undefined
  }))
}
self.addEventListener('message', event => {
  if (event.data?.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting())
  if (event.data?.type === syncTag) event.waitUntil(wake().catch(() => {}))
})
self.addEventListener('sync', event => {
  if (event.tag === syncTag) event.waitUntil(wake())
})
