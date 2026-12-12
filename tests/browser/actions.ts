import type { Page } from '@playwright/test'

export async function quickAction(
  page: Page,
  name: 'Expense' | 'Income' | 'Favorites' | 'Transfer'
) {
  await page.getByRole('button', { name: 'Quick actions', exact: true }).click()
  await page
    .getByRole('listitem')
    .filter({ hasText: new RegExp(`^${name}$`) })
    .click()
}

export async function openExpense(page: Page, description: string) {
  await quickAction(page, 'Expense')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Amount', { exact: true }).fill('12.34')
  await dialog.getByLabel('Comment (optional)', { exact: true }).fill(description)
  await dialog.locator('.v-select').filter({ hasText: 'Category' }).click()
  await page.getByRole('option', { name: 'Food', exact: true }).click()
  return dialog
}
