import { computed } from 'vue'
import { currentTransactionSnapshot } from '@/utils/localTransactions'
import { hiddenTransactionIds } from '@/utils/undoDelete'
import { canProjectCreate, pendingActivity, pendingMovement } from './usePendingActivity'
import { tags } from './useTags'
import { cachedCategories, localRecurrences } from './useProjectedCatalog'
import { readCache, readFallbackCache } from '@/utils/cache'
import { queryLocalTransactions } from '@/utils/transactionQueries'
import type { Account, Category, Transaction } from '@/types'

export function pendingTransactions(props: {
  accounts: Account[]
  categories?: Category[]
  query: string
  includedOnly?: boolean
  confirmed: Transaction[]
}) {
  const operations = pendingActivity.value
  if (!operations.length) return []
  const categories = props.categories?.length ? props.categories : cachedCategories()
  const mainId = props.accounts.find(row => row.isMain)?.id ?? `main-${operations[0]!.userId}`
  const confirmedIds = new Set(props.confirmed.map(row => row.clientId).filter(Boolean))
  const lastEdit = new Map(
    operations
      .filter(op => op.method === 'PUT' && op.status !== 'blocked')
      .map(op => [op.path, op.id])
  )
  const rows = operations.flatMap((operation, index) => {
    if (operation.status === 'blocked') return []
    if (
      operation.method === 'PUT' &&
      (operation.id !== lastEdit.get(operation.path) ||
        hiddenTransactionIds.value.has(Number(operation.path.split('/')[2])))
    )
      return []
    const body = pendingMovement(operation)
    if (
      !body ||
      (operation.method === 'POST' &&
        body.clientId &&
        confirmedIds.has(body.clientId) &&
        !operation.deferredMovementEdit)
    )
      return []
    if (operation.method === 'POST' && body.clientId) confirmedIds.add(body.clientId)
    const accountId = body.accountId ?? mainId
    const account = props.accounts.find(row => row.id === accountId)
    if (props.includedOnly && (!account || account.excludeFromTotalBalance)) return []
    const transaction: Transaction = {
      id: index - operations.length,
      clientId: body.clientId,
      userId: operation.userId,
      accountId,
      account: account ?? null,
      amount: body.amount,
      date: body.date,
      type: body.type,
      categoryId: body.categoryId,
      category: categories.find(row => row.id === body.categoryId) ?? null,
      tags: tags.value.filter(tag => body.tagIds.includes(tag.id)),
      description: body.description,
      recurringId: null,
      createdAt: new Date(operation.createdAt).toISOString()
    }
    return [{ operation, transaction }]
  })
  const query = new URLSearchParams(props.query)
  query.set('page', '1')
  query.set('perPage', String(Math.max(1, rows.length)))
  const byId = new Map(rows.map(row => [row.transaction.id, row]))
  return queryLocalTransactions(
    rows.map(row => row.transaction),
    query,
    mainId
  ).items.map(row => byId.get(row.id)!)
}

export type PendingTransactionsList = ReturnType<typeof pendingTransactions>

export function projectedCreates(items: PendingTransactionsList, savedAt: number) {
  return items
    .filter(
      ({ operation, transaction }) => transaction.clientId && canProjectCreate(operation, savedAt)
    )
    .map(item => item.transaction)
}

// Keep speculative rows out of the confirmed snapshot and of server-only actions.
// One projection supplies all periods, including edits that move between accounts.
export const localMovementChanges = computed(() => {
  const hidden = hiddenTransactionIds.value
  const recurring = localRecurrences.value
  if (
    !recurring.length &&
    !hidden.size &&
    !pendingActivity.value.some(item => item.path.startsWith('/transactions'))
  )
    return null
  const snapshot = currentTransactionSnapshot()
  if (!snapshot) return null
  const accounts =
    readCache<Account[]>('/accounts')?.data ?? readFallbackCache<Account[]>('/accounts')?.data ?? []
  const pending = pendingTransactions({ accounts, query: '', confirmed: snapshot.data.items })
  const replaced = new Set(hidden)
  const additions: Transaction[] = [...recurring]
  for (const { operation, transaction } of pending) {
    if (operation.deferredMovementEdit && transaction.clientId) {
      const original = snapshot.data.items.find(row => row.clientId === transaction.clientId)
      if (original) replaced.add(original.id)
    }
    if (operation.method === 'PUT') replaced.add(Number(operation.path.split('/')[2]))
    additions.push(transaction)
  }
  const confirmed = replaced.size
    ? snapshot.data.items.filter(tx => !replaced.has(tx.id))
    : snapshot.data.items
  if (!additions.length && confirmed.length === snapshot.data.items.length) return null
  return {
    confirmed,
    items: confirmed.concat(additions),
    ledger: snapshot.data.ledger,
    savedAt: snapshot.savedAt
  }
})
