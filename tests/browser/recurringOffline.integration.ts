import { randomUUID } from 'node:crypto'
import { expect, test } from '@playwright/test'

test('recurring rules stay editable and deletable offline without rewriting past movements', async ({
  page,
  context
}) => {
  test.setTimeout(90_000)
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Rule owner',
      email: `rules-${randomUUID()}@example.test`,
      password: 'secret123',
      timeZone: 'America/Lima'
    }
  })
  expect(registration.status()).toBe(201)
  const { user, token } = await registration.json()
  const headers = { Authorization: `Bearer ${token}` }
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const category = categories.find((item: { type: string }) => item.type === 'Expense')
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' })
  const yesterday = new Date(Date.parse(today) - 86400000).toISOString().slice(0, 10)
  expect(
    (
      await page.request.put(`/api/accounts/main-${user.id}`, {
        headers,
        data: { openingBalance: 100, mutationId: randomUUID(), editedAt: new Date().toISOString() }
      })
    ).status()
  ).toBe(200)
  // This rule was scheduled yesterday. One actual movement is already on record.
  const saved = await page.request.post('/api/recurring', {
    headers,
    data: {
      clientId: randomUUID(),
      accountId: `main-${user.id}`,
      description: 'Earlier rule',
      amount: 10,
      type: 'Expense',
      categoryId: category.id,
      frequency: 'MONTH',
      interval: 1,
      startDate: today,
      effectiveDay: yesterday
    }
  })
  expect(saved.status()).toBe(201)
  const history = async () =>
    (await (await page.request.get('/api/transactions/local', { headers })).json()).items
  const earlier = await history()
  expect(earlier).toHaveLength(1)
  expect(earlier[0]).toMatchObject({ amount: 10, comment: 'Earlier rule' })

  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/recurring')
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  await button('Pending Changes').click()
  await expect(page.getByRole('dialog', { name: 'Pending Changes' })).toContainText(
    'Offline data ready'
  )
  await button('Close dialog').click()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  const queueSize = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('porkex_outbox') || '[]').length)
  const create = async (name: string) => {
    await button('New Rule').click()
    const form = page.getByRole('dialog', { name: 'New Recurring Rule' })
    await form.getByLabel('Amount', { exact: true }).fill('12.34')
    await form.getByLabel('Comment', { exact: true }).fill(name)
    await form.locator('.v-select').filter({ hasText: 'Category' }).click()
    await page.getByRole('option', { name: category.name, exact: true }).click()
    await button('Create').click()
    await expect(button('Edit ' + name)).toBeVisible()
  }
  const edit = async (name: string, replacement: string) => {
    await button('Edit ' + name).click()
    const form = page.getByRole('dialog', { name: 'Edit Recurring Rule' })
    await form.getByLabel('Amount', { exact: true }).fill('25.75')
    await form.getByLabel('Comment', { exact: true }).fill(replacement)
    await form.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(button('Edit ' + replacement)).toBeVisible()
    await expect(button('Edit ' + name)).toHaveCount(0)
  }
  const remove = async (name: string) => {
    await button('Delete ' + name).click()
    const confirm = page.getByRole('dialog', { name: 'Delete rule?' })
    await confirm.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(button('Delete ' + name)).toHaveCount(0)
  }
  await context.setOffline(true)
  await create('Local rule')
  await edit('Local rule', 'Local revised')
  await create('Temporary rule')
  await remove('Temporary rule')
  await edit('Earlier rule', 'Earlier revised')
  await page.reload()
  await expect(button('Edit Local revised')).toBeVisible()
  await expect(button('Edit Earlier revised')).toBeVisible()
  await expect(button('Edit Temporary rule')).toHaveCount(0)
  await expect.poll(queueSize).toBeGreaterThan(0)
  await context.setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(queueSize, { timeout: 20000 }).toBe(0)
  const readRules = async () => (await page.request.get('/api/recurring', { headers })).json()
  const rules = await readRules()
  expect(rules).toHaveLength(2)
  for (const description of ['Earlier revised', 'Local revised'])
    expect(rules).toContainEqual(expect.objectContaining({ description, amount: 25.75 }))
  expect(await history()).toEqual(earlier)
  await context.setOffline(true)
  await remove('Earlier revised')
  await expect.poll(queueSize).toBe(1)
  await context.setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect.poll(queueSize, { timeout: 20000 }).toBe(0)
  expect(await readRules()).toHaveLength(1)
  expect(await history()).toEqual([{ ...earlier[0], recurringId: null }])
})

test('Lima midnights apply offline income before expenses and preserve the pre-edit amount', async ({
  page,
  context
}) => {
  test.setTimeout(90000)
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Local rule owner',
      email: `daily-${randomUUID()}@example.test`,
      password: 'secret123',
      timeZone: 'America/Lima'
    }
  })
  expect(registration.status()).toBe(201)
  const { user, token } = await registration.json()
  const headers = { Authorization: `Bearer ${token}` }
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const today = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' })
  const day = (ago: number) =>
    new Date(Date.parse(today) - ago * 86400000).toISOString().slice(0, 10)
  const midnight = (ago: number) => new Date(day(ago) + 'T00:00:00-05:00')
  const beforeMidnight = new Date(+midnight(1) - 1000)
  await page.clock.setFixedTime(beforeMidnight)
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const balance = page.locator('.dashboard-total')
  await page.goto('/')
  await expect(balance).toHaveText('$0.00')
  await button('Pending Changes').click()
  await expect(page.getByRole('dialog', { name: 'Pending Changes' })).toContainText(
    'Offline data ready'
  )
  await button('Close dialog').click()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await context.setOffline(true)
  // Insert the expense first on an empty account. It must wait for the income.
  for (const type of ['Expense', 'Income']) {
    await page.goto('/recurring?type=' + type)
    await button('New Rule').click()
    const form = page.getByRole('dialog', { name: 'New Recurring Rule' })
    const amount = form.getByLabel('Amount', { exact: true })
    const comment = form.getByLabel('Comment', { exact: true })
    // Wait for the dialog to accept pointer input before typing on mobile.
    await amount.click()
    await amount.fill(type === 'Expense' ? '10' : '20')
    await comment.fill('Daily ' + type)
    await form.locator('.v-select').filter({ hasText: 'Category' }).click()
    const category = categories.find((item: { type: string }) => item.type === type)
    await page.getByRole('option', { name: category.name, exact: true }).click()
    await form.locator('.v-select').filter({ hasText: 'Repeats' }).click()
    await page.getByRole('option', { name: 'Daily', exact: true }).click()
    await expect(amount).toHaveValue(type === 'Expense' ? '10' : '20')
    await expect(comment).toHaveValue('Daily ' + type)
    await button('Create').click()
    await expect(button('Edit Daily ' + type)).toBeVisible()
  }
  await page.goto('/')
  await expect(balance).toHaveText('$0.00')
  await page.clock.setFixedTime(midnight(1))
  await page.reload()
  await expect(balance).toHaveText('$10.00')
  await page.goto('/recurring')
  await button('Edit Daily Expense').click()
  const edit = page.getByRole('dialog', { name: 'Edit Recurring Rule' })
  await edit.getByLabel('Amount', { exact: true }).fill('5')
  await edit.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(edit).not.toBeVisible()
  await page.goto('/')
  await expect(balance).toHaveText('$10.00')
  await page.clock.setFixedTime(midnight(0))
  await page.reload()
  await expect(balance).toHaveText('$25.00')
  await context.setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect
    .poll(
      () => page.evaluate(() => JSON.parse(localStorage.getItem('porkex_outbox') || '[]').length),
      { timeout: 20000 }
    )
    .toBe(0)
  const { items } = await (await page.request.get('/api/transactions/local', { headers })).json()
  expect(items).toHaveLength(4)
  for (const ago of [0, 1]) {
    const date = day(ago) + 'T00:00:00.000Z'
    expect(items).toContainEqual(expect.objectContaining({ type: 'Income', amount: 20, date }))
    expect(items).toContainEqual(
      expect.objectContaining({ type: 'Expense', amount: ago ? 10 : 5, date })
    )
  }
  await page.reload()
  await expect(balance).toHaveText('$25.00')
})
