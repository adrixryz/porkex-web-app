import { computed, type Ref } from 'vue'
import { recurrenceProjection } from '@/utils/localRecurrence'
import { currentTransactionSnapshot } from '@/utils/localTransactions'
import { recurringCacheVersion } from '@/utils/cache'
import type { Account, Category, RecurringRule } from '@/types'
import { readCache, readFallbackCache } from '@/utils/cache'
import { localCategoryId } from '@/utils/categoryDependencies'
import { initialNextDate } from '@/utils/recurrenceSchedule'
import { localRuleId } from '@/utils/recurring'
import { toDateInput, todayInput } from '@/utils/date'
import { canProjectCreate, pendingActivity } from './usePendingActivity'
import { tags } from './useTags'

/** Server-assigned integer IDs must never be guessed or sent back in dependent requests. */
export function catalogChanges(resource: 'categories' | 'budgets' | 'recurring', savedAt: number) {
  return pendingActivity.value.flatMap((op, index) => {
    const [, name, key, ...segments] = op.path.split('?')[0]!.split('/')
    if (name !== resource || op.status === 'blocked') return []
    if (resource === 'budgets' && op.method === 'POST' && !canProjectCreate(op, savedAt)) return []
    try {
      const body = JSON.parse(op.body ?? '{}')
      if (!body || typeof body !== 'object' || Array.isArray(body)) return []
      const clientId =
        resource === 'recurring'
          ? op.method === 'POST'
            ? body.clientId
            : key === 'client'
              ? segments.shift()
              : undefined
          : undefined
      const id = clientId
        ? localRuleId(clientId)
        : op.method === 'POST'
          ? resource === 'categories'
            ? localCategoryId(op.id)
            : -index - 1
          : Number(key)
      if (
        !Number.isSafeInteger(id) ||
        !id ||
        (resource !== 'categories' && id < 0 && op.method !== 'POST' && !clientId)
      )
        return []
      const [action, date] = segments
      return [{ op, id, body, clientId, occurrence: action === 'occurrences' ? date : undefined }]
    } catch {
      return []
    }
  })
}

export function cachedCategories() {
  return projectCategories(
    (readCache<Category[]>('/categories') ?? readFallbackCache<Category[]>('/categories'))?.data ??
      []
  )
}

export function useProjectedCategories(source: Readonly<Ref<Category[]>>) {
  return computed(() => projectCategories(source.value))
}

function projectCategories(source: Category[]) {
  const rows = new Map(source.map(row => [row.id, row]))
  for (const { id, op, body } of catalogChanges('categories', 0)) {
    if (op.method === 'DELETE') {
      rows.delete(id)
      continue
    }
    const previous = rows.get(id)
    if (op.method !== 'POST' && !previous) continue
    if (op.method === 'POST' && body.clientId) {
      const acknowledged = source.find(row => row.clientId === body.clientId)
      if (acknowledged) rows.delete(acknowledged.id)
    }
    rows.set(id, {
      transactionCount: 0,
      allTimeCount: 0,
      budgetCount: 0,
      recurringCount: 0,
      total: 0,
      position: Number.MAX_SAFE_INTEGER,
      ...previous,
      id,
      userId: op.userId,
      clientId: body.clientId ?? previous?.clientId,
      name: body.name,
      type: body.type,
      color: body.color
    })
  }
  return [...rows.values()]
}

export function useProjectedRules(source: Ref<RecurringRule[]>, savedAt: Readonly<Ref<number>>) {
  return computed(() => projectedSchedule(source.value, savedAt.value).rules)
}

function projectedSchedule(source: RecurringRule[], savedAt: number) {
  void recurringCacheVersion.value
  const snapshot = currentTransactionSnapshot()
  const accounts =
    (readCache<Account[]>('/accounts') ?? readFallbackCache<Account[]>('/accounts'))?.data ?? []
  const today = todayInput()
  const { generated, advance } = recurrenceProjection(
    snapshot ? accounts : [],
    cachedCategories(),
    snapshot?.data.items ?? [],
    today
  )
  const rules = projectRules(source, savedAt, advance)
  advance(new Map(rules.map(rule => [rule.id, rule])), today)
  return { rules, generated }
}

export const localRecurrences = computed(() => {
  void recurringCacheVersion.value
  void pendingActivity.value
  const entry =
    readCache<RecurringRule[]>('/recurring') ?? readFallbackCache<RecurringRule[]>('/recurring')
  return projectedSchedule(entry?.data ?? [], entry?.savedAt ?? 0).generated
})

export function projectRules(
  source: RecurringRule[],
  savedAt: number,
  beforeChange?: (rows: Map<number, RecurringRule>, throughDay: string) => void
) {
  const rows = new Map(source.map(row => [row.id, { ...row }]))
  const serverIds = new Map(source.filter(row => row.clientId).map(row => [row.clientId, row.id]))
  for (const change of catalogChanges('recurring', savedAt)) {
    const { op, body, clientId, occurrence } = change
    const id = serverIds.get(clientId) ?? change.id
    // A refreshed snapshot may already contain a create whose response was lost.
    if (op.method === 'POST' && id > 0) continue
    const effectiveDay = body.effectiveDay ?? todayInput()
    beforeChange?.(rows, effectiveDay)
    const previous = rows.get(id)
    if (op.method === 'DELETE') {
      rows.delete(id)
      continue
    }
    if (!previous && (id > 0 || occurrence)) continue
    const selectedTags = Array.isArray(body.tagIds)
      ? tags.value.filter(tag => body.tagIds.includes(tag.id))
      : (previous?.tags ?? [])
    if (occurrence && previous) {
      if (occurrence !== toDateInput(previous.nextDate)) continue
      if (body.kind === 'SKIP') {
        const date = initialNextDate(
          toDateInput(previous.startDate),
          previous.frequency,
          previous.interval,
          occurrence
        )
        rows.set(id, {
          ...previous,
          nextDate: date,
          nextException: null,
          active: !previous.endDate || date <= toDateInput(previous.endDate)
        })
      } else if (body.kind === 'EDIT') {
        rows.set(id, {
          ...previous,
          nextException: {
            date: occurrence,
            amount: Number(body.amount),
            categoryId: body.categoryId,
            comment: body.comment ?? '',
            tags: selectedTags
          }
        })
      }
      continue
    }
    const now = new Date(op.createdAt).toISOString()
    const rule: RecurringRule = {
      createdAt: now,
      active: true,
      ...previous,
      ...body,
      clientId: clientId ?? previous?.clientId,
      id,
      userId: op.userId,
      updatedAt: now,
      tags: selectedTags,
      amount: Number(body.amount),
      category: cachedCategories().find(c => c.id === body.categoryId) ?? previous?.category ?? null
    }
    if (
      !previous ||
      toDateInput(previous.startDate) !== toDateInput(rule.startDate) ||
      previous.interval !== rule.interval ||
      previous.frequency !== rule.frequency ||
      (!previous.active && rule.active)
    ) {
      rule.nextDate = initialNextDate(
        toDateInput(rule.startDate),
        rule.frequency,
        rule.interval,
        effectiveDay
      )
    }
    if (
      previous &&
      (toDateInput(previous.nextDate) !== toDateInput(rule.nextDate) || previous.type !== rule.type)
    )
      rule.nextException = null
    if (rule.endDate && toDateInput(rule.nextDate) > toDateInput(rule.endDate)) rule.active = false
    rows.set(id, rule)
  }
  return [...rows.values()]
}
