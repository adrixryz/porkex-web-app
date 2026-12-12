/** The queue index changes on every acknowledgement. Keep references stable across reloads. */
export function localCatalogId(mutationId: string) {
  const prefix = mutationId.replaceAll('-', '').slice(0, 13)
  if (/^[0-9a-f]{13}$/i.test(prefix)) return -(Number.parseInt(prefix, 16) + 1)
  // Older stored operation IDs were not necessarily UUIDs.
  let hash = 0
  for (const character of mutationId) hash = Math.imul(hash, 31) + character.charCodeAt(0)
  return -((hash >>> 0) + 1)
}
