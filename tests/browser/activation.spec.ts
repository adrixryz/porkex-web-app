import { test, expect, type Page } from '@playwright/test'
import { openExpense } from './actions'

// Trace snapshots can stall worker activation in Chromium. Keep screenshots
// and action traces for both real service worker update scenarios.
test.use({ trace: { mode: 'retain-on-failure', snapshots: false, screenshots: true } })

test.beforeEach(async ({ page }, info) => {
  page.on('dialog', dialog => dialog.accept())
  await page.addInitScript(key => {
    if (sessionStorage.getItem('test-session')) return
    sessionStorage.setItem('test-session', 'yes')
    localStorage.setItem('porkex_token', key)
    localStorage.setItem(
      'porkex_user',
      JSON.stringify({ id: 1, name: 'Personal', email: 'owner@example.com' })
    )
  }, info.testId + '@example.test')
})

async function verifySafeWorkerUpdate(page: Page) {
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { name: 'Transactions', exact: true })).toBeVisible()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  const dialog = await openExpense(page, 'Unsaved draft')
  await page.request.post('/__test/version')
  await page.evaluate(async () => {
    await (await navigator.serviceWorker.getRegistration())!.update()
  })
  await expect(page.getByText('A new version is available.', { exact: false })).toBeVisible()
  const update = page.getByRole('button', { name: 'Update', exact: true })
  await expect(update).toBeDisabled()
  await expect(dialog.getByLabel('Comment (optional)', { exact: true })).toHaveValue(
    'Unsaved draft'
  )
  expect(
    await page.evaluate(async () => !!(await navigator.serviceWorker.getRegistration())?.waiting)
  ).toBe(true)
  await expect(page.getByRole('button', { name: 'Later', exact: true })).toHaveCount(0)
  await expect(dialog.getByLabel('Comment (optional)', { exact: true })).toHaveValue(
    'Unsaved draft'
  )
  await dialog.getByRole('button', { name: 'Close dialog' }).click()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(update).toBeEnabled()
  const navigation = page.waitForEvent('framenavigated', {
    predicate: frame => frame === page.mainFrame()
  })
  await update.click()
  await navigation
  await expect(page.getByRole('heading', { name: 'Transactions', exact: true })).toBeVisible()
}
test('real waiting service worker protects a modified form until explicit update', async ({
  page
}) => {
  await verifySafeWorkerUpdate(page)
})
test('explicit update completes when registration starts without a controller', async ({
  page
}) => {
  // Reproduce Workbox's initial-registration classification even though a real
  // worker later becomes active. Its controlling callback omits onNeedReload
  // in this case; worker installation/activation is still the real browser API.
  await page.addInitScript(() => {
    Object.defineProperty(navigator.serviceWorker, 'controller', { get: () => null })
  })
  await verifySafeWorkerUpdate(page)
})
