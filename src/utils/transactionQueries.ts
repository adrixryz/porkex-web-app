import type { Transaction, TransactionsResponse } from '@/types'

const foldAscii = (value: string) => value.replace(/[A-Z]/g, letter => letter.toLowerCase())

// SQLite's default LIKE folds ASCII case and treats % and _ as wildcards.
function matchesText(search: string) {
  const needle = foldAscii(search)
  if (!needle) return () => true
  if (!/[%_]/.test(needle)) return (value: string) => foldAscii(value).includes(needle)

  const pattern = [...`%${needle}%`]
  return (value: string) => {
    const letters = [...foldAscii(value)]
    let textIndex = 0
    let patternIndex = 0
    let wildcard = -1
    let wildcardEnd = 0
    while (textIndex < letters.length) {
      const next = pattern[patternIndex]
      if (next === '%') {
        wildcard = patternIndex++
        wildcardEnd = textIndex
      } else if (next === '_' || next === letters[textIndex]) {
        patternIndex++
        textIndex++
      } else if (wildcard >= 0) {
        patternIndex = wildcard + 1
        textIndex = ++wildcardEnd
      } else {
        return false
      }
    }
    while (pattern[patternIndex] === '%') patternIndex++
    return patternIndex === pattern.length
  }
}

export function queryLocalTransactions(
  transactions: readonly Transaction[],
  query: URLSearchParams,
  mainAccountId: string
): TransactionsResponse {
  const type = query.get('type')
  const category = query.get('categoryId')
  const account = query.get('accountId')
  const tagId = query.get('tagId')
  const min = Math.round(Number(query.get('min') ?? 0) * 100)
  const max = Math.round(Number(query.get('max') ?? Infinity) * 100)
  const search = matchesText(query.get('search')?.trim() ?? '')
  const from = query.get('from') ?? ''
  const to = query.get('to') ?? '9999-12-31'
  const filtered: Transaction[] = []
  let cents = 0
  let earliestDate: string | null = null
  for (const row of transactions) {
    const amount = Math.round(row.amount * 100)
    if (type && row.type !== type) continue
    if (category && String(row.categoryId) !== category) continue
    if (account && (row.accountId ?? mainAccountId) !== account) continue
    if (tagId && !row.tags?.some(tag => tag.id === tagId)) continue
    if (amount < min || amount > max) continue
    if (!search(row.description ?? row.comment ?? '') && !search(row.category?.name ?? '')) continue
    const day = row.date.slice(0, 10)
    if (!earliestDate || day < earliestDate) earliestDate = day
    if (day < from || day > to) continue
    filtered.push(row)
    cents += amount
  }
  sortTransactions(filtered, query.get('sortBy'), query.get('order'))
  const perPage = Math.max(1, Number(query.get('perPage')) || 20)
  const totalPages = Math.max(1, Math.ceil(filtered.length / perPage))
  const page = Math.min(totalPages, Math.max(1, Number(query.get('page')) || 1))
  return {
    earliestDate,
    items: filtered.slice((page - 1) * perPage, page * perPage),
    total: filtered.length,
    totalAmount: cents / 100,
    page,
    perPage,
    totalPages
  }
}

export function sortTransactions(rows: Transaction[], sortBy: string | null, order: string | null) {
  const direction = order === 'asc' ? 1 : -1
  return rows.sort((a, b) => {
    const primary =
      sortBy === 'amount'
        ? a.amount - b.amount
        : a.date.slice(0, 10).localeCompare(b.date.slice(0, 10))
    // Negative IDs are local inserts, newer than the last confirmed ID.
    const insertion = Number(a.id < 0) - Number(b.id < 0) || a.id - b.id
    return (primary || insertion) * direction
  })
}
