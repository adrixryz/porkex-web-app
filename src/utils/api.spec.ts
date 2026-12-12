import { beforeEach, describe, expect, it, vi } from 'vite-plus/test'
import {
  activeWrites,
  api as transportApi,
  clearAuth,
  getSessionIdentity,
  isQueuedResponse,
  onlineApi,
  readJson,
  fetchJson,
  recurringState,
  setToken,
  setUser,
  syncPendingWrites
} from './api'
import {
  enqueue,
  firstBlockedMutation,
  revisePending,
  flushOutbox,
  pendingCount,
  setOutboxUser,
  type QueuedMutation
} from './outbox'
import { writeCache } from './cache'
import { resetConnection } from './connection'
import { DATA_REVALIDATE_EVENT } from './revalidation'
import { deferred, installTestLocks } from './locks.test-helper'
import { lastConfirmedWrite } from './syncStatus'

// Transport fixtures are complete domain payloads; validation has its own negative tests.
function api(path: string, options: RequestInit = {}) {
  if (typeof options.body === 'string') {
    const defaults = path.startsWith('/transactions')
      ? { amount: 10, type: 'Expense', categoryId: 1 }
      : path.startsWith('/recurring')
        ? {
            amount: 10,
            type: 'Expense',
            categoryId: 1,
            frequency: 'MONTH',
            startDate: '2020-01-01'
          }
        : path.startsWith('/budgets')
          ? { amount: 50, categoryId: 4, period: 'MONTH' }
          : path.startsWith('/categories')
            ? { name: 'Food', type: 'Expense' }
            : {}
    options = { ...options, body: JSON.stringify({ ...defaults, ...JSON.parse(options.body) }) }
  }
  return transportApi(path, options)
}

const TOKEN = 'test-token'

it('never shares a pre-write response with a read started after confirmation', async () => {
  const old = deferred<Response>()
  let reads = 0
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) => {
      if (url.endsWith('/dashboard'))
        return ++reads === 1 ? old.promise : new Response('{"balance":20}')
      return new Response('{}')
    })
  )
  try {
    const before = fetchJson('/dashboard')
    await Promise.resolve()
    await api('/transactions', { method: 'POST', body: '{"amount":10}' })
    await expect(fetchJson('/dashboard')).resolves.toEqual({ balance: 20 })
    old.resolve(new Response('{"balance":10}'))
    await expect(before).resolves.toEqual({ balance: 10 })
    expect(reads).toBe(2)
  } finally {
    vi.unstubAllGlobals()
  }
})

it.each(['<html>proxy failure</html>', '', 'null', 'true'])(
  'rejects invalid successful API responses instead of caching %s',
  async body => {
    await expect(readJson(new Response(body))).rejects.toThrow('invalid response')
  }
)

describe('online CSV transfers', () => {
  it('never queues failed previews, confirmations or exports', async () => {
    vi.stubGlobal('fetch', networkDown())
    try {
      for (const path of [
        '/transactions/import/preview',
        '/transactions/import',
        '/transactions/export'
      ]) {
        await expect(
          onlineApi(path, {
            method: path.endsWith('export') ? 'GET' : 'POST',
            body: path.endsWith('export') ? undefined : '{}'
          })
        ).rejects.toThrow('Failed to fetch')
        expect(pendingCount.value).toBe(0)
        expect(activeWrites.value).toBe(0)
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('blocks confirmations behind pending writes and rejects offline requests before sending', async () => {
    vi.stubGlobal('fetch', networkDown())
    try {
      await api('/transactions', { method: 'POST', body: '{}' })
      const fetchMock = vi.mocked(fetch)
      fetchMock.mockClear()
      await expect(
        onlineApi('/transactions/import', { method: 'POST', body: '{}' })
      ).rejects.toMatchObject({ notSent: true })
      expect(fetchMock).not.toHaveBeenCalled()
      vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
      await expect(onlineApi('/transactions/export')).rejects.toMatchObject({ notSent: true })
      expect(fetchMock).not.toHaveBeenCalled()
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })
  it('invalidates confirmed data and protects an in-flight import from session changes', async () => {
    const revalidate = vi.fn()
    window.addEventListener(DATA_REVALIDATE_EVENT, revalidate)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"imported":1}'))
    )
    try {
      await onlineApi('/transactions/import', { method: 'POST', body: '{}' })
      expect(revalidate).toHaveBeenCalled()
      const pending = deferred<Response>()
      vi.mocked(fetch).mockImplementationOnce(() => pending.promise)
      const request = onlineApi('/transactions/import/preview', { method: 'POST', body: '{}' })
      expect(activeWrites.value).toBe(1)
      setUser({ id: 2, name: 'Other', email: 'other@example.com' })
      pending.resolve(new Response('{}'))
      await expect(request).rejects.toThrow()
      expect(activeWrites.value).toBe(0)
      expect(pendingCount.value).toBe(0)
    } finally {
      window.removeEventListener(DATA_REVALIDATE_EVENT, revalidate)
      vi.unstubAllGlobals()
    }
  })
})

// A fetch that fails the way a dead network does: fetch() itself rejects.
const networkDown = () =>
  vi.fn(async () => {
    throw new TypeError('Failed to fetch')
  })

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  installTestLocks()
  setToken(TOKEN)
  setUser({ id: 1, name: 'Test', email: 'test@example.com' })
  recurringState.value = 'ready'
  resetConnection()
})

describe('reads are never queued', () => {
  it('rethrows so the view can show the cached data instead', async () => {
    vi.stubGlobal('fetch', networkDown())

    await expect(api('/dashboard')).rejects.toThrow()
    expect(pendingCount.value).toBe(0)
    vi.unstubAllGlobals()
  })
})

it('keeps catalog create keys stable across a lost response and replay', async () => {
  const bodies: Record<string, unknown>[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, options: RequestInit) => {
      bodies.push(JSON.parse(options.body as string))
      if (bodies.length === 1) throw new TypeError('Lost response')
      return Response.json({ id: 42 })
    })
  )
  try {
    await api('/categories', { method: 'POST', body: '{"name":"Food"}' })
    await syncPendingWrites()
    expect(bodies).toHaveLength(2)
    expect(bodies[0]!.clientId).toBeTruthy()
    expect(bodies[1]!.clientId).toBe(bodies[0]!.clientId)
    expect(pendingCount.value).toBe(0)
  } finally {
    vi.unstubAllGlobals()
  }
})

describe('writes that never reach the server are queued', () => {
  it('returns a 202 the caller can treat as success', async () => {
    vi.stubGlobal('fetch', networkDown())

    const res = await api('/transactions', {
      method: 'POST',
      body: JSON.stringify({ amount: 10, type: 'Expense' })
    })

    expect(res.status).toBe(202)
    await expect(res.json()).resolves.toEqual({ queued: true })
    vi.unstubAllGlobals()
  })

  it('adds the write to the queue', async () => {
    vi.stubGlobal('fetch', networkDown())

    await api('/transactions', { method: 'POST', body: '{"amount":10}' })

    expect(pendingCount.value).toBe(1)
    vi.unstubAllGlobals()
  })

  it('keeps the method, path and body for the replay', async () => {
    vi.stubGlobal('fetch', networkDown())

    await api('/budgets', { method: 'POST', body: '{"amount":50,"categoryId":4}' })

    const send = vi.fn(async (_m: QueuedMutation) => new Response('{}', { status: 200 }))
    await flushOutbox(send)

    const sent = send.mock.calls[0][0] as { method: string; path: string; body: string }
    expect(sent.method).toBe('POST')
    expect(sent.path).toBe('/budgets')
    expect(JSON.parse(sent.body!)).toMatchObject({ amount: 50, categoryId: 4 })
    vi.unstubAllGlobals()
  })
})

describe('a password change is never queued', () => {
  it('rethrows instead of storing the passwords in localStorage', async () => {
    vi.stubGlobal('fetch', networkDown())

    await expect(
      api('/password', {
        method: 'PUT',
        body: JSON.stringify({ currentPassword: 'vieja123', newPassword: 'nueva123' })
      })
    ).rejects.toThrow()

    expect(pendingCount.value).toBe(0)
    expect(localStorage.getItem('porkex_outbox')).toBeNull()
    vi.unstubAllGlobals()
  })
})

describe('writes the server answered are not queued', () => {
  it('a 400 is not a network problem', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{"error":"bad"}', { status: 400 }))
    )

    await api('/transactions', { method: 'POST', body: '{}' })

    expect(pendingCount.value).toBe(0)
    vi.unstubAllGlobals()
  })

  it('a 500 is not queued either: the server did answer', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 500 }))
    )

    await api('/transactions', { method: 'POST', body: '{}' })

    expect(pendingCount.value).toBe(0)
    vi.unstubAllGlobals()
  })

  it('a 401 is not queued: replaying it with a new token would write to the wrong account', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 401 }))
    )

    await expect(api('/transactions', { method: 'POST', body: '{}' })).rejects.toThrow(
      'Session expired'
    )
    expect(pendingCount.value).toBe(0)
    vi.unstubAllGlobals()
  })
})

describe('the idempotency key', () => {
  it('is attached on the first attempt, not at flush time', async () => {
    // This is the case that would otherwise duplicate: the server creates the
    // row, the response is lost, and the replay arrives without the id.
    const sentBodies: string[] = []
    let calls = 0
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        calls += 1
        if (init.body) sentBodies.push(init.body as string)
        if (calls === 1) throw new TypeError('Failed to fetch')
        return new Response('{}', { status: 200 })
      })
    )

    await api('/transactions', {
      method: 'POST',
      body: JSON.stringify({ amount: 12.34, type: 'Expense' })
    })

    const firstId = JSON.parse(sentBodies[0]).clientId
    expect(firstId).toBeTruthy()

    await flushOutbox(async m => {
      sentBodies.push(m.body as string)
      return new Response('{}', { status: 200 })
    })

    // Same id on the replay, so the backend recognises it and returns the row
    // it already has instead of writing a second one.
    expect(JSON.parse(sentBodies[1]).clientId).toBe(firstId)
    vi.unstubAllGlobals()
  })

  it('is unique per write', async () => {
    vi.stubGlobal('fetch', networkDown())

    await api('/transactions', { method: 'POST', body: '{"a":1}' })
    await api('/transactions', { method: 'POST', body: '{"a":1}' })

    const send = vi.fn(async (m: QueuedMutation) => {
      const id = JSON.parse(m.body!).clientId
      return new Response('{}', { status: 200, headers: { 'x-id': String(id) } })
    })
    await flushOutbox(send)

    const first = JSON.parse((send.mock.calls[0][0] as QueuedMutation).body!).clientId
    const second = JSON.parse((send.mock.calls[1][0] as QueuedMutation).body!).clientId
    expect(first).not.toBe(second)
    vi.unstubAllGlobals()
  })

  it('is added to a recurring-rule create too', async () => {
    vi.stubGlobal('fetch', networkDown())

    await api('/recurring', { method: 'POST', body: JSON.stringify({ frequency: 'MONTH' }) })

    const send = vi.fn(async (_m: QueuedMutation) => new Response('{}', { status: 200 }))
    await flushOutbox(send)

    const body = (send.mock.calls[0][0] as QueuedMutation).body!
    expect(JSON.parse(body).clientId).toBeTruthy()
    vi.unstubAllGlobals()
  })

  it('is not added to catalog updates', async () => {
    vi.stubGlobal('fetch', networkDown())

    await api('/categories/1', { method: 'PUT', body: '{"name":"Food"}' })

    const send = vi.fn(async (_m: QueuedMutation) => new Response('{}', { status: 200 }))
    await flushOutbox(send)

    const body = (send.mock.calls[0][0] as QueuedMutation).body!
    expect(JSON.parse(body)).toMatchObject({ name: 'Food' })
    vi.unstubAllGlobals()
  })

  it('is not added to a transaction update: only creates can duplicate', async () => {
    vi.stubGlobal('fetch', networkDown())

    await api('/transactions/7', { method: 'PUT', body: '{"amount":5}' })

    const send = vi.fn(async (_m: QueuedMutation) => new Response('{}', { status: 200 }))
    await flushOutbox(send)

    const body = (send.mock.calls[0][0] as QueuedMutation).body!
    expect(JSON.parse(body)).toMatchObject({ amount: 5 })
    expect(JSON.parse(body).clientId).toBeUndefined()
    vi.unstubAllGlobals()
  })

  it('leaves an existing clientId alone', async () => {
    vi.stubGlobal('fetch', networkDown())

    await api('/transactions', {
      method: 'POST',
      body: JSON.stringify({ amount: 1, clientId: 'mine' })
    })

    const send = vi.fn(async (_m: QueuedMutation) => new Response('{}', { status: 200 }))
    await flushOutbox(send)

    const body = (send.mock.calls[0][0] as QueuedMutation).body!
    expect(JSON.parse(body).clientId).toBe('mine')
    vi.unstubAllGlobals()
  })
})

describe('a request that hangs is treated like a dead network', () => {
  const timedOut = () =>
    vi.fn(async () => {
      // AbortSignal.timeout() rejects the fetch with this DOMException.
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    })

  it('queues a write that timed out', async () => {
    vi.stubGlobal('fetch', timedOut())

    const res = await api('/transactions', { method: 'POST', body: '{"amount":1}' })

    expect(res.status).toBe(202)
    expect(pendingCount.value).toBe(1)
    vi.unstubAllGlobals()
  })

  it('rethrows a read that timed out, so the cached copy is shown', async () => {
    vi.stubGlobal('fetch', timedOut())

    await expect(api('/dashboard')).rejects.toThrow()
    expect(pendingCount.value).toBe(0)
    vi.unstubAllGlobals()
  })
})

describe('cache invalidation after a write', () => {
  it('a successful create drops the cached reads it would contradict', async () => {
    writeCache('/dashboard', { globalBalance: 0 })
    writeCache('/profile', { name: 'Ada' })

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 201 }))
    )
    await api('/transactions', { method: 'POST', body: '{}' })

    const stored = JSON.parse(localStorage.getItem('porkex_cache')!)
    expect(stored['/dashboard']).toBeUndefined()
    expect(stored['/profile']).toBeDefined()
    vi.unstubAllGlobals()
  })

  it('a write to budgets also drops the other reads, because a budget changes the dashboard glance and the spent figures', async () => {
    writeCache('/transactions?page=1', { items: [] })
    writeCache('/budgets?period=MONTH', { budgets: [] })

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 201 }))
    )
    await api('/budgets', { method: 'POST', body: '{}' })

    const stored = JSON.parse(localStorage.getItem('porkex_cache')!)
    expect(stored['/budgets?period=MONTH']).toBeUndefined()
    expect(stored['/transactions?page=1']).toBeUndefined()
    vi.unstubAllGlobals()
  })

  it('a failed write does not invalidate anything', async () => {
    writeCache('/dashboard', { globalBalance: 0 })

    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 400 }))
    )
    await api('/transactions', { method: 'POST', body: '{}' })

    const stored = JSON.parse(localStorage.getItem('porkex_cache')!)
    expect(stored['/dashboard']).toBeDefined()
    vi.unstubAllGlobals()
  })
})

describe('logout', () => {
  it('clears credentials and cache while preserving the account-owned queue', async () => {
    vi.stubGlobal('fetch', networkDown())
    await api('/transactions', { method: 'POST', body: '{}' })
    writeCache('/dashboard', { globalBalance: 1 })
    vi.unstubAllGlobals()

    clearAuth()

    expect(pendingCount.value).toBe(0)
    expect(localStorage.getItem('porkex_cache')).toBeNull()
    expect(localStorage.getItem('porkex_token')).toBeNull()
    expect(JSON.parse(localStorage.getItem('porkex_outbox')!)).toHaveLength(1)
    setToken(TOKEN)
    setUser({ id: 1, name: 'Test', email: 'test@example.com' })
    expect(pendingCount.value).toBe(1)
  })
})

describe('ordered writes and session boundaries', () => {
  const pending = (over: Partial<QueuedMutation> = {}) => ({
    id: 'pending',
    userId: 1,
    method: 'PUT',
    path: '/transactions/7',
    body: JSON.stringify({
      amount: 10,
      mutationId: 'pending-edit',
      editedAt: new Date().toISOString()
    }),
    ...over
  })

  it('persists the original create before sending and settles it when confirmed', async () => {
    const received = deferred<void>()
    const response = deferred<Response>()
    const send = vi.fn(async (_url: string, options: RequestInit) => {
      const pending = JSON.parse(localStorage.getItem('porkex_outbox') ?? '[]')[0]
      expect(pending.outcome).toBe('unknown')
      expect(pending.body).toBe(options.body)
      received.resolve()
      return response.promise
    })
    vi.stubGlobal('fetch', send)
    try {
      const write = api('/transactions', { method: 'POST', body: '{}' })
      await received.promise
      expect(pendingCount.value).toBe(1)
      expect(lastConfirmedWrite(1)).toBeNull()
      response.resolve(new Response('{}', { status: 201 }))
      expect((await write).status).toBe(201)
      expect(pendingCount.value).toBe(0)
      expect(lastConfirmedWrite(1)).toBeGreaterThan(0)
      expect(lastConfirmedWrite(2)).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('persists a second save while the first replay is still waiting for the server', async () => {
    await enqueue(pending())
    const started = deferred<void>()
    const reply = deferred<Response>()
    const send = vi.fn(async () => {
      started.resolve()
      return reply.promise
    })
    vi.stubGlobal('fetch', send)
    const replay = syncPendingWrites()
    try {
      await started.promise
      const second = await api('/transactions/7', { method: 'PUT', body: '{"amount":20}' })
      expect(isQueuedResponse(second)).toBe(true)
      expect(pendingCount.value).toBe(2)
      expect(send).toHaveBeenCalledOnce()
    } finally {
      reply.resolve(new Response('{}', { status: 503 }))
      await replay
      vi.unstubAllGlobals()
    }
  })

  it('sends the old edit before the new edit, preventing rollback', async () => {
    await enqueue(pending())
    const amounts: number[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        amounts.push(JSON.parse(init.body as string).amount)
        return new Response('{}', { status: 200 })
      })
    )
    const queued = await api('/transactions/7', { method: 'PUT', body: '{"amount":20}' })
    expect(isQueuedResponse(queued)).toBe(true)
    expect(amounts).toEqual([])
    await syncPendingWrites()
    expect(amounts).toEqual([10, 20])
    expect(pendingCount.value).toBe(0)
    vi.unstubAllGlobals()
  })

  it('queues newer changes behind a rejected first item and preserves FIFO during replay', async () => {
    await enqueue(pending())
    const send = vi.fn(async () => new Response('{"error":"Missing"}', { status: 404 }))
    vi.stubGlobal('fetch', send)
    const response = await api('/transactions/7', { method: 'PUT', body: '{"amount":20}' })
    expect(isQueuedResponse(response)).toBe(true)
    expect(send).not.toHaveBeenCalled()
    await syncPendingWrites()
    expect(send).toHaveBeenCalledOnce()
    expect(pendingCount.value).toBe(2)
    vi.unstubAllGlobals()
  })

  it('surfaces failed persistence instead of returning queued success', async () => {
    vi.stubGlobal('fetch', networkDown())
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    await expect(api('/transactions', { method: 'POST', body: '{}' })).rejects.toThrow(
      'Could not save'
    )
    expect(pendingCount.value).toBe(0)
    vi.unstubAllGlobals()
  })

  it('does not send a write if safe locking is unavailable, while reads still work', async () => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined })
    const send = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', send)
    await expect(api('/transactions', { method: 'POST', body: '{}' })).rejects.toThrow(
      'updated browser'
    )
    expect(send).not.toHaveBeenCalled()
    await api('/dashboard')
    expect(send).toHaveBeenCalledOnce()
    vi.unstubAllGlobals()
  })

  it('preserves a replay receiving 401 for the original account', async () => {
    await enqueue(pending())
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 401 }))
    )
    await syncPendingWrites()
    expect(localStorage.getItem('porkex_token')).toBeNull()
    expect(JSON.parse(localStorage.getItem('porkex_outbox')!)).toHaveLength(1)
    setToken('another-token')
    setUser({ id: 2, name: 'Other', email: 'other@example.com' })
    const send = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', send)
    await syncPendingWrites()
    expect(send).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('a late 401 from the old token cannot sign a newer session out', async () => {
    const waiting = deferred<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn(() => waiting.promise)
    )
    const oldIdentity = getSessionIdentity()
    const reading = api('/dashboard')
    clearAuth()
    setToken('new-token')
    setUser({ id: 2, name: 'Other', email: 'other@example.com' })
    waiting.resolve(new Response('{}', { status: 401 }))
    await expect(reading).rejects.toThrow('Session changed')
    expect(getSessionIdentity()).not.toBe(oldIdentity)
    expect(localStorage.getItem('porkex_token')).toBe('new-token')
    vi.unstubAllGlobals()
  })

  it('does not persist a failed old write under the new account', async () => {
    const started = deferred<void>()
    const waiting = deferred<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        started.resolve()
        return waiting.promise
      })
    )
    const writing = api('/transactions', { method: 'POST', body: '{}' })
    await started.promise
    setToken('new-token')
    setUser({ id: 2, name: 'Other', email: 'other@example.com' })
    waiting.reject(new TypeError('Offline'))
    await expect(writing).rejects.toThrow('Session changed')
    expect(JSON.parse(localStorage.getItem('porkex_outbox')!)).toMatchObject([{ userId: 1 }])
    expect(pendingCount.value).toBe(0)
    vi.unstubAllGlobals()
  })

  it('does not assign legacy entries to an account that logs in later', async () => {
    localStorage.setItem(
      'porkex_outbox',
      JSON.stringify([
        {
          id: 'legacy',
          method: 'PUT',
          path: '/profile',
          body: '{}',
          createdAt: 0,
          attempts: 0
        }
      ])
    )
    setOutboxUser(1)
    const send = vi.fn(async () => new Response('{"id":1}', { status: 200 }))
    vi.stubGlobal('fetch', send)
    await syncPendingWrites()
    expect(send).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem('porkex_outbox')!)[0].userId).toBeUndefined()
    vi.unstubAllGlobals()
  })
})

describe('confirmed synchronization and response metadata', () => {
  it('invalidates cached reads and asks active views to refresh after replay', async () => {
    const body = JSON.stringify({
      mutationId: crypto.randomUUID(),
      editedAt: new Date().toISOString()
    })
    await enqueue({ id: 'replay', userId: 1, method: 'PUT', path: '/profile', body })
    await enqueue({ id: 'replay-2', userId: 1, method: 'PUT', path: '/transactions/1', body })
    writeCache('/dashboard', { balance: 10 })
    writeCache('/profile', { name: 'Old' })
    const revalidate = vi.fn()
    window.addEventListener(DATA_REVALIDATE_EVENT, revalidate)
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('{}', { status: 200 }))
    )
    await syncPendingWrites()
    await Promise.resolve()
    expect(JSON.parse(localStorage.getItem('porkex_cache')!)).toEqual({})
    expect(revalidate).toHaveBeenCalledOnce()
    window.removeEventListener(DATA_REVALIDATE_EVENT, revalidate)
    vi.unstubAllGlobals()
  })

  it('uses the account timezone on reads and replays while preserving body dates', async () => {
    setUser({ id: 1, name: 'Test', email: 'test@example.com', timeZone: 'Europe/Madrid' })
    const send = vi.fn(
      async (_url: string, _options: RequestInit) => new Response('{}', { status: 200 })
    )
    vi.stubGlobal('fetch', send)
    await api('/dashboard')
    const headers = new Headers(send.mock.calls[0]?.[1].headers)
    expect(headers.get('X-Porkex-Time-Zone')).toBe('Europe/Madrid')
    await enqueue({
      id: 'zone',
      userId: 1,
      method: 'PUT',
      path: '/transactions/1',
      body: JSON.stringify({
        date: '2026-10-16',
        mutationId: 'zone-edit',
        editedAt: new Date().toISOString()
      })
    })
    await syncPendingWrites()
    const queuedHeaders = new Headers(send.mock.calls.at(-1)?.[1].headers)
    expect(queuedHeaders.get('X-Porkex-Time-Zone')).toBe('Europe/Madrid')
    expect(JSON.parse(send.mock.calls.at(-1)![1].body as string).date).toBe('2026-10-16')
    vi.unstubAllGlobals()
  })

  it('replays a balance edit with the timezone captured when it was saved', async () => {
    const send = vi.fn(
      async (_url: string, _options: RequestInit) => new Response('{}', { status: 200 })
    )
    vi.stubGlobal('fetch', send)
    const user = { id: 1, name: 'Test', email: 'test@example.com' }
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    try {
      setUser({ ...user, timeZone: 'Pacific/Kiritimati' })
      const response = await api('/accounts/cash', { method: 'PUT', body: '{"balance":20}' })
      expect(isQueuedResponse(response)).toBe(true)
      expect(send).not.toHaveBeenCalled()
      online.mockReturnValue(true)
      setUser({ ...user, timeZone: 'America/Lima' })
      await syncPendingWrites()
      expect(new Headers(send.mock.calls[0]?.[1].headers).get('X-Porkex-Time-Zone')).toBe(
        'Pacific/Kiritimati'
      )
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })

  it('reports incomplete recurring materialization while retaining useful API data', async () => {
    const retry = vi.fn()
    window.addEventListener('porkex-read-failed', retry)
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response('{}', {
            status: 200,
            headers: { 'X-Porkex-Recurring-State': 'failed' }
          })
      )
    )
    const response = await api('/dashboard')
    expect(response.ok).toBe(true)
    expect(recurringState.value).toBe('failed')
    expect(retry).toHaveBeenCalledOnce()
    window.removeEventListener('porkex-read-failed', retry)
    vi.unstubAllGlobals()
  })

  it('exposes active writes including password requests for update protection', async () => {
    const started = deferred<void>()
    const waiting = deferred<Response>()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        started.resolve()
        return waiting.promise
      })
    )
    const writing = api('/password', { method: 'PUT', body: '{}' })
    await started.promise
    expect(activeWrites.value).toBe(1)
    waiting.resolve(new Response('{"success":true,"token":"renewed-token"}', { status: 200 }))
    await writing
    expect(activeWrites.value).toBe(0)
    vi.unstubAllGlobals()
  })
})

it('counts writes waiting for the send lock as active until they settle', async () => {
  const waiting = deferred<Response>()
  const started = deferred<void>()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      started.resolve()
      return waiting.promise
    })
  )
  const first = api('/transactions/1', { method: 'PUT', body: '{}' })
  await started.promise
  const second = api('/transactions/1', { method: 'PUT', body: '{}' })
  expect(activeWrites.value).toBe(2)
  waiting.resolve(new Response('{}'))
  await Promise.all([first, second])
  expect(activeWrites.value).toBe(0)
  vi.unstubAllGlobals()
})

describe('legacy migration across app upgrades', () => {
  const legacy = () => {
    localStorage.setItem(
      'porkex_outbox',
      JSON.stringify([
        { id: 'old', method: 'PUT', path: '/transactions/1', body: '{}', createdAt: 0, attempts: 0 }
      ])
    )
  }

  it('verifies the original account but preserves an unstamped legacy edit for explicit retry', async () => {
    legacy()
    vi.resetModules()
    const upgraded = await import('./api')
    const calls: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(url)
        return new Response(url.endsWith('/profile') ? '{"id":1}' : '{}', { status: 200 })
      })
    )
    await upgraded.syncPendingWrites()
    expect(calls).toEqual(['/api/profile'])
    expect(JSON.parse(localStorage.getItem('porkex_outbox')!)).toMatchObject([
      { userId: 1, status: 'blocked', body: '{}' }
    ])
    vi.unstubAllGlobals()
  })

  it('does not associate a signed-out legacy queue with a later login, even after reload', async () => {
    localStorage.clear()
    legacy()
    vi.resetModules()
    const upgraded = await import('./api')
    expect(localStorage.getItem('porkex_legacy_outbox_owner')).toBe('null')
    upgraded.setToken('new-token')
    upgraded.setUser({ id: 2, name: 'Other', email: 'other@example.com' })
    vi.resetModules()
    const reloaded = await import('./api')
    const send = vi.fn(async () => new Response('{"id":2}', { status: 200 }))
    vi.stubGlobal('fetch', send)
    await reloaded.syncPendingWrites()
    expect(send).not.toHaveBeenCalled()
    expect(JSON.parse(localStorage.getItem('porkex_outbox')!)[0].userId).toBeUndefined()
    vi.unstubAllGlobals()
  })
})

describe('cold or temporarily unavailable API gateways', () => {
  it('queues the next write without another cold-start request', async () => {
    const send = vi.fn(async () => new Response('{}', { status: 503 }))
    vi.stubGlobal('fetch', send)
    try {
      expect((await api('/transactions', { method: 'POST', body: '{"amount":5}' })).status).toBe(
        202
      )
      expect((await api('/transactions', { method: 'POST', body: '{"amount":7}' })).status).toBe(
        202
      )
      expect(send).toHaveBeenCalledOnce()
      expect(pendingCount.value).toBe(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it.each([408, 502, 503, 504])(
    'durably queues a write after HTTP %s with its original client ID',
    async status => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('{}', { status }))
      )
      try {
        const response = await api('/transactions', {
          method: 'POST',
          body: '{"amount":5,"clientId":"cold-save"}'
        })
        expect(response.status).toBe(202)
        expect(pendingCount.value).toBe(1)
        const send = vi.fn(async (_mutation: QueuedMutation) => new Response('{}'))
        await flushOutbox(send)
        expect(JSON.parse(send.mock.calls[0]![0].body!)).toMatchObject({
          clientId: 'cold-save',
          amount: 5
        })
        expect(pendingCount.value).toBe(0)
      } finally {
        vi.unstubAllGlobals()
      }
    }
  )
  it.each([400, 409])(
    'keeps rejected HTTP %s visible for correction without queueing it',
    async status => {
      vi.stubGlobal(
        'fetch',
        vi.fn(async () => new Response('{}', { status }))
      )
      try {
        expect((await api('/transactions', { method: 'POST', body: '{"amount":5}' })).status).toBe(
          status
        )
        expect(pendingCount.value).toBe(0)
      } finally {
        vi.unstubAllGlobals()
      }
    }
  )
})

it('preserves an older local edit for explicit correction when the server has a newer version', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ id: 21, syncStatus: 'superseded' }))
    .mockResolvedValueOnce(Response.json({ id: 21, syncStatus: 'applied' }))
  vi.stubGlobal('fetch', fetcher)
  try {
    const response = await api('/transactions/21', {
      method: 'PUT',
      body: JSON.stringify({ date: '2026-01-01', comment: 'Local', amount: 16 })
    })
    expect(response.status).toBe(202)
    const item = firstBlockedMutation.value!
    expect(item.lastError).toContain('newer edit')
    expect(item.outcome).toBe('rejected')
    await syncPendingWrites()
    expect(fetcher).toHaveBeenCalledTimes(1)
    await revisePending(item.id, item.body!)
    await syncPendingWrites()
    expect(pendingCount.value).toBe(0)
    expect(JSON.parse(fetcher.mock.calls[1]![1].body).mutationId).not.toBe(
      JSON.parse(item.body!).mutationId
    )
  } finally {
    vi.unstubAllGlobals()
  }
})
