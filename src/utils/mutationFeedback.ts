import { showSnack } from '@/composables/useSnackbar'

// Queued writes are visible in Pending Changes. Only report a confirmed result here.
export function notifyMutation(queued: boolean, confirmed: string, superseded = false) {
  if (queued) return
  if (superseded) showSnack('A newer edit was kept. The movement has been refreshed.', 'info')
  else showSnack(confirmed)
}
