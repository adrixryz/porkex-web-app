import { ref } from 'vue'

const KEY = 'porkex_last_confirmed_write:'
const revision = ref(0)

export function lastConfirmedWrite(userId: number) {
  void revision.value
  try {
    const value = Number(localStorage.getItem(KEY + userId))
    return Number.isFinite(value) && value > 0 ? value : null
  } catch {
    return null
  }
}

export function recordConfirmedWrite(userId: number) {
  try {
    localStorage.setItem(KEY + userId, String(Date.now()))
    revision.value++
  } catch {
    // Failure to record the timestamp cannot change the outcome of the write.
  }
}

window.addEventListener('storage', event => {
  if (event.key === null || event.key.startsWith(KEY)) revision.value++
})
