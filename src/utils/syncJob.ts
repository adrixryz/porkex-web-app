import type { QueuedMutation } from './outbox'
import type { Account, Profile, Transaction } from '@/types'
import type { LocalLedger } from './localTransactions'

export const syncTag = 'porkex-durable-writes-v1'
export const backgroundReady = 'porkex-background-ready'
export const apiBase = (import.meta.env.VITE_API_BASE ?? '').replace(/\/+$/, '') + '/api'
export interface WorkingCopy {
  savedAt: number
  profile: Profile
  accounts: Account[]
  transactions: { items: Transaction[]; ledger: LocalLedger }
  catalogs: Record<string, unknown>
}
export interface SyncJob {
  timeZone?: string
  version: string
  userId: number
  token: string
  api: string
  original: QueuedMutation[]
  queue: QueuedMutation[]
  scheduled: (QueuedMutation & { deadline: number })[]
  completed?: boolean
  mappings?: [number, number][]
  copy?: WorkingCopy
}
let database: Promise<IDBDatabase> | undefined
function open() {
  database ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('porkex-sync', 1)
    request.onupgradeneeded = () => request.result.createObjectStore('work')
    request.onerror = () => reject(request.error)
    request.onsuccess = () => {
      const db = request.result
      db.onversionchange = () => {
        db.close()
        database = undefined
      }
      resolve(db)
    }
  }).catch(error => {
    database = undefined
    throw error
  })
  return database
}

/** The page can revoke or replace a job while a cold API request is in flight. */
export async function syncJob(next?: SyncJob | null, expected?: string) {
  const db = await open()
  return new Promise<SyncJob | undefined>((resolve, reject) => {
    const tx = db.transaction('work', next === undefined ? 'readonly' : 'readwrite')
    const store = tx.objectStore('work')
    const read = store.get('active')
    let job: SyncJob | undefined
    read.onsuccess = () => {
      job = read.result
      if (next === undefined) return
      if (expected !== undefined && job?.version !== expected) {
        job = undefined
        return
      }
      if (next) store.put(next, 'active')
      else store.delete('active')
      job = next ?? undefined
    }
    tx.oncomplete = () => resolve(job)
    tx.onabort = () => reject(tx.error)
  })
}

export function workingRequests(today: string, weekStart: string) {
  return [
    { key: '/categories', url: '/categories' },
    { key: '/tags', url: '/tags' },
    {
      key: '/budgets?weekStart=' + weekStart,
      url: '/budgets?today=' + today + '&weekStart=' + weekStart
    },
    { key: '/recurring', url: '/recurring' },
    { key: '/favorites', url: '/favorites' }
  ]
}
