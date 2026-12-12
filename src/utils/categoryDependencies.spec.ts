import { beforeEach, expect, it, vi } from 'vite-plus/test'
import { ref } from 'vue'
import { localCategoryId } from './categoryDependencies'
import {
  discardPending,
  drainOutbox,
  enqueue,
  ownedPending,
  revisePending,
  setOutboxUser
} from './outbox'
import { installTestLocks } from './locks.test-helper'
import { useProjectedCategories } from '@/composables/useProjectedCatalog'
import { mutationError } from './validation'

const creation = {
  id: '35fae051-d001-4281-b146-0e56f4ec83bc',
  userId: 1,
  method: 'POST',
  path: '/categories',
  body: JSON.stringify({ name: 'Reading', type: 'Expense', color: '#abdef1', clientId: 'reading' })
}
const localId = localCategoryId(creation.id)
const expense = {
  id: 'book',
  userId: 1,
  method: 'POST',
  path: '/transactions',
  body: JSON.stringify({
    categoryId: localId,
    amount: 12,
    type: 'Expense',
    comment: String(localId),
    clientId: 'book'
  })
}
const order = {
  id: 'order',
  userId: 1,
  method: 'PUT',
  path: '/categories/order',
  body: JSON.stringify({ ids: [localId, 10, 4] })
}

beforeEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
  installTestLocks()
  localStorage.porkex_user = JSON.stringify({ id: 1 })
  setOutboxUser(1)
})

it('keeps category identities stable while the queue advances, resolving dependencies atomically', async () => {
  await enqueue({ ...expense, id: 'earlier', body: '{"categoryId":8}' })
  await enqueue(creation)
  await enqueue(expense)
  await enqueue(order)
  await enqueue({
    ...order,
    id: 'edit',
    path: '/categories/' + localId,
    body: '{"name":"Books","type":"Expense"}'
  })
  for (const path of [
    '/favorites',
    '/recurring',
    '/budgets',
    '/recurring/2/occurrences/2026-12-12'
  ])
    await enqueue({ ...expense, id: path, path })
  const projected = useProjectedCategories(ref([]))
  expect(projected.value).toMatchObject([{ id: localId, name: 'Books' }])
  expect(mutationError(expense.path, expense.method, expense.body)).toBeNull()
  await drainOutbox(
    1,
    async () => Response.json({ id: 7 }),
    () => true,
    1
  )
  expect(projected.value[0]?.id).toBe(localId)
  await drainOutbox(
    1,
    async () => Response.json({ id: 39 }),
    () => true,
    1
  )
  const pending = ownedPending(1)
  expect(JSON.parse(pending[0]!.body!)).toMatchObject({ categoryId: 39, comment: String(localId) })
  expect(JSON.parse(pending[1]!.body!).ids).toEqual([39, 10, 4])
  expect(pending[2]!.path).toBe('/categories/39')
  for (const operation of pending.slice(3)) expect(JSON.parse(operation.body!).categoryId).toBe(39)
})

it('rejects dangling and cross-user references, and protects dependent movements on discard', async () => {
  await enqueue(creation)
  await enqueue(order)
  await expect(enqueue({ ...expense, userId: 2 })).rejects.toThrow('category changed')
  await enqueue(expense)
  await expect(discardPending(creation.id, true)).rejects.toThrow('changes using this category')
  await discardPending(expense.id)
  await discardPending(creation.id, true)
  expect(ownedPending(1)).toMatchObject([{ id: 'order', body: '{"ids":[10,4]}' }])
  await expect(enqueue(expense)).rejects.toThrow('category changed')
})

it('resolves a later category used in an edit before replaying the original uncertain movement', async () => {
  await enqueue({ ...expense, body: '{"categoryId":1,"clientId":"book"}', outcome: 'unknown' })
  await enqueue(creation)
  await revisePending(expense.id, expense.body)
  expect(ownedPending(1).map(op => op.id)).toEqual([creation.id, expense.id])
  await drainOutbox(
    1,
    async () => Response.json({ id: 33 }),
    () => true,
    1
  )
  const item = ownedPending(1)[0]!
  expect(JSON.parse(item.body!).categoryId).toBe(1)
  expect(JSON.parse(item.deferredMovementEdit!).categoryId).toBe(33)
})

it('preserves a category and dependent writes if the server omits the assigned ID', async () => {
  await enqueue(creation)
  await enqueue(expense)
  const send = vi.fn(async () => Response.json({}))
  await expect(drainOutbox(1, send)).resolves.toMatchObject({ stopped: 'blocked', sent: 0 })
  expect(send).toHaveBeenCalledTimes(1)
  expect(ownedPending(1)).toMatchObject([
    { id: creation.id, status: 'blocked' },
    { id: expense.id }
  ])
})
