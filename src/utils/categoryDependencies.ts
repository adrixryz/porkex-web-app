type Operation = { path: string; body: string | null; deferredMovementEdit?: string }

export { localCatalogId as localCategoryId } from './localCatalogId'

export function categoryReferences(op: Operation): number[] {
  const ids = new Set<number>()
  const pathId = /^\/categories\/(-\d+)$/.exec(op.path)?.[1]
  if (pathId) ids.add(Number(pathId))
  for (const raw of [op.body, op.deferredMovementEdit]) {
    if (!raw || !raw.includes('-')) continue
    const payload = JSON.parse(raw)
    if (Number(payload?.categoryId) < 0) ids.add(Number(payload.categoryId))
    if (op.path === '/categories/order' && Array.isArray(payload?.ids))
      for (const id of payload.ids) if (id < 0) ids.add(Number(id))
  }
  return [...ids]
}

/** Only rewrite category fields, never amounts, comments, or IDs owned by another resource. */
export function remapCategory<T extends Operation>(op: T, localId: number, serverId: number): T {
  const rewrite = (raw: string) => {
    if (!raw.includes(String(localId))) return raw
    const payload = JSON.parse(raw)
    if (Number(payload?.categoryId) === localId) payload.categoryId = serverId
    else if (op.path === '/categories/order' && Array.isArray(payload?.ids))
      payload.ids = payload.ids.map((id: number) => (id === localId ? serverId : id))
    else return raw
    return JSON.stringify(payload)
  }
  return {
    ...op,
    path: op.path === `/categories/${localId}` ? `/categories/${serverId}` : op.path,
    body: op.body ? rewrite(op.body) : op.body,
    ...(op.deferredMovementEdit ? { deferredMovementEdit: rewrite(op.deferredMovementEdit) } : {})
  }
}
