import { beforeEach, expect, it } from 'vite-plus/test'
import { enqueue, setOutboxUser } from '@/utils/outbox'
import { installTestLocks } from '@/utils/locks.test-helper'
import { rulePath } from '@/utils/recurring'
import { requiresEditStamp } from '@/utils/editStamp'
import { mutationError } from '@/utils/validation'
import { projectRules } from './useProjectedCatalog'

const creation = {
  clientId: 'monthly',
  amount: 10,
  categoryId: 2,
  type: 'Expense',
  description: 'Subscription',
  frequency: 'MONTH',
  interval: 1,
  startDate: '2026-12-12',
  effectiveDay: '2026-12-12'
}

beforeEach(() => {
  localStorage.clear()
  localStorage.porkex_user = JSON.stringify({ id: 1 })
  installTestLocks()
  setOutboxUser(1)
})

async function add(id: string, method: string, path: string, payload: object) {
  await enqueue({ id, userId: 1, method, path, body: JSON.stringify(payload) })
}

it('preserves the local rule across queued edits, date overrides and a replayed create', async () => {
  await add('create', 'POST', '/recurring', creation)
  const rule = projectRules([], 0)[0]!
  expect(rule.nextDate).toBe('2027-01-12')
  const path = rulePath(rule)
  expect(path).toBe('/recurring/client/monthly')
  expect(requiresEditStamp('PUT', path)).toBe(true)
  expect(mutationError(path, 'PUT', JSON.stringify({ ...creation, interval: 0 }))).toContain(
    'Interval'
  )
  const { clientId, ...base } = creation
  await add('edit', 'PUT', path, { ...base, amount: 25 })
  await add('skip', 'PUT', path + '/occurrences/2027-01-12', {
    kind: 'SKIP',
    effectiveDay: '2026-12-15'
  })
  expect(projectRules([], 0)).toMatchObject([
    { id: rule.id, clientId, nextDate: '2027-02-12', amount: 25 }
  ])
  const confirmed = { ...rule, id: 99 }
  const snapshots: [string, number | undefined][] = []
  const projected = projectRules([confirmed], Date.now(), (rows, through) => {
    snapshots.push([through, rows.get(99)?.amount])
  })
  expect(snapshots).toEqual([
    ['2026-12-12', 10],
    ['2026-12-15', 25]
  ])
  expect(projected).toMatchObject([{ id: 99, amount: 25, nextDate: '2027-02-12' }])
  expect(confirmed).toMatchObject({ amount: 10, nextDate: '2027-01-12' })
  await add('delete', 'DELETE', path, { effectiveDay: '2026-12-16' })
  expect(projectRules([], 0)).toEqual([])
  expect(projectRules([confirmed], Date.now())).toEqual([])
})
