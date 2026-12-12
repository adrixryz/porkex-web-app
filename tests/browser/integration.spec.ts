import { randomUUID } from 'node:crypto'
import { quickAction } from './actions'
import { test, expect } from '@playwright/test'
import { expectIncomeExpenseChart } from './charts'
import { readFile } from 'node:fs/promises'

test('local workspace survives a cold API, loads all views and replays each change once', async ({
  page
}, info) => {
  test.setTimeout(120_000)
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Local owner',
      email: `local-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { user, token } = await registration.json()
  const headers = { Authorization: `Bearer ${token}`, 'X-Porkex-Time-Zone': 'America/Lima' }
  expect(
    (
      await page.request.put(`/api/accounts/main-${user.id}`, {
        headers,
        data: { openingBalance: 100, mutationId: randomUUID(), editedAt: new Date().toISOString() }
      })
    ).status()
  ).toBe(200)
  const cash = randomUUID()
  expect(
    (
      await page.request.post('/api/accounts', {
        headers,
        data: { id: cash, name: 'Cash', openingBalance: 30 }
      })
    ).status()
  ).toBe(201)
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const category = categories.find((item: { type: string }) => item.type === 'Expense')
  const income = categories.find((item: { type: string }) => item.type === 'Income')
  expect(
    (
      await page.request.post('/api/transactions', {
        headers,
        data: {
          clientId: randomUUID(),
          accountId: cash,
          amount: 10,
          categoryId: category.id,
          type: 'Expense',
          comment: 'Cash purchase'
        }
      })
    ).status()
  ).toBe(201)
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  const panel = page.getByRole('dialog', { name: 'Pending Changes' })
  const openPanel = () => page.getByRole('button', { name: 'Pending Changes', exact: true }).click()
  const count = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('porkex_outbox') || '[]').length)
  const balance = page.locator('.dashboard-total')
  const comment = 'Local groceries'
  const salary = 'Local salary'
  const vacation = 'Local vacation'
  const remote = 'Server purchase'
  const purchase = page.getByText(comment, { exact: true })
  const existing = page.getByText('Cash purchase', { exact: true })
  const errors: string[] = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => {
    // Vue catches component setup errors and logs them instead of raising pageerror.
    if (message.type() === 'error' && /^(Reference|Type|Range|Syntax)Error:/.test(message.text()))
      errors.push(message.text())
  })
  await page.goto('/')
  await expect(balance).toHaveText('$120.00')
  await openPanel()
  await expect(panel).toContainText('Offline data ready')

  // The phone still has internet. Hold every API response until the UI saves,
  // then return proxy failures while changing views and reloading the PWA.
  let release!: () => void
  const cold = new Promise<void>(resolve => {
    release = resolve
  })
  let requests = 0
  let probes = 0
  await page.route('**/api/**', async route => {
    requests++
    if (route.request().url().endsWith('/api/profile')) probes++
    await cold
    await route.fulfill({ status: 503, json: { error: 'Backend unavailable' } })
  })
  try {
    await page.reload()
    await expect(balance).toHaveText('$120.00')
    await expect(existing).toBeVisible()
    await expect.poll(() => requests).toBeGreaterThan(0)
    const addMovement = async (
      type: 'Expense' | 'Income',
      name: string,
      amount: string,
      label: string
    ) => {
      await quickAction(page, type)
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('Amount', { exact: true }).fill(amount)
      await dialog.getByLabel('Comment (optional)', { exact: true }).fill(label)
      await dialog.locator('.v-select').filter({ hasText: 'Category' }).click()
      await page.getByRole('option', { name, exact: true }).click()
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      await expect(dialog).not.toBeVisible({ timeout: 2500 })
    }
    await addMovement('Expense', category.name, '12.34', comment)
    await expect(purchase).toBeVisible()
    await expect(balance).toHaveText('$107.66')
    await expect.poll(count).toBe(1)
    // A profile probe checks reachability before replay so unsent changes stay editable.
    const firstAttempts = probes
    await page.reload()
    await expect(balance).toHaveText('$107.66')
    await expect.poll(() => probes).toBeGreaterThan(firstAttempts)
    await addMovement('Income', income.name, '50.00', salary)
    await expect(page.getByText(salary, { exact: true })).toBeVisible()
    await expect(balance).toHaveText('$157.66')
    await expect.poll(count).toBe(2)
  } finally {
    release()
  }
  const quiet = async () => {
    await expect(page.locator('main .v-alert:visible, .v-snackbar:visible')).toHaveCount(0)
  }
  await quiet()
  await openPanel()
  await expect(panel).toContainText(comment)
  await expect(panel).toContainText(salary)
  await panel.getByRole('button', { name: 'Close dialog' }).click()
  await page.locator('.balance-select').click()
  await page.getByRole('option', { name: 'Cash', exact: true }).click()
  await expect(balance).toHaveText('$20.00')
  await expect(existing).toBeVisible()
  await expect(purchase).toHaveCount(0)
  await page.locator('.balance-select').click()
  await page.getByRole('option', { name: 'Total', exact: true }).click()
  await expect(balance).toHaveText('$157.66')
  await page.goto('/transactions?period=month&type=Expense')
  await expect(purchase).toBeVisible()
  await expect(existing).toBeVisible()
  await expect(page.getByText('Total: $22.34', { exact: true })).toBeVisible()
  await page.getByLabel('Search transactions', { exact: true }).fill('groceries')
  await expect(existing).toHaveCount(0)
  await expect(purchase).toBeVisible()
  await expect(page.getByText('Total: $12.34', { exact: true })).toBeVisible()
  await quiet()
  await page.goto('/accounts')
  await expect(page.getByText('$137.66', { exact: true })).toBeVisible()
  await quiet()
  await page.goto('/categories')
  await expect(
    page.getByRole('button', { name: `Edit ${category.name}`, exact: true })
  ).toBeVisible()
  await quiet()
  await page.goto('/goals')
  await expect(page.getByText('No savings goals yet', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'New Goal', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New goal', exact: true })
  await dialog.getByLabel('Name', { exact: true }).click()
  await dialog.getByLabel('Name', { exact: true }).fill(vacation)
  await dialog.getByLabel('Target amount', { exact: true }).fill('800')
  await expect(dialog.getByLabel('Name', { exact: true })).toHaveValue(vacation)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByText(vacation, { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText(vacation, { exact: true })).toBeVisible()
  await quiet()
  await page.goto('/recurring')
  await expect(page.getByText('No recurring rules yet', { exact: true })).toBeVisible()
  await quiet()
  await page.goto('/budgets')
  await expect(page.getByText(/^No budgets for /)).toBeVisible()
  await quiet()
  await page.goto('/analytics?months=3&days=7')
  await expect(page.getByRole('region', { name: 'Category Comparison' })).toContainText(
    category.name
  )
  await expect(page.getByRole('img', { name: 'Balance trend for the last 7 days' })).toBeVisible()
  await quiet()
  await page.goto('/settings')
  await expect(page.getByLabel('Display Name', { exact: true })).toHaveValue(user.name)
  await quiet()
  await page.goto('/')
  await expect(balance).toHaveText('$157.66')
  await expect(purchase).toBeVisible()
  await expect(page.getByText(salary, { exact: true })).toBeVisible()
  await expect.poll(count).toBe(3)
  await quiet()
  // APIRequestContext bypasses the browser's disconnected route.
  expect(
    (
      await page.request.post('/api/transactions', {
        headers,
        data: {
          clientId: randomUUID(),
          accountId: cash,
          amount: 5,
          categoryId: category.id,
          type: 'Expense',
          comment: remote
        }
      })
    ).status()
  ).toBe(201)
  await expect(page.getByText(remote, { exact: true })).toHaveCount(0)
  await page.unroute('**/api/**')
  await expect.poll(count, { timeout: 30_000 }).toBe(0)
  const response = await page.request.get('/api/transactions?search=Local', { headers })
  const data = await response.json()
  expect(data.total).toBe(2)
  expect(data.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ type: 'Expense', amount: 12.34 }),
      expect.objectContaining({ type: 'Income', amount: 50 })
    ])
  )
  expect(await (await page.request.get('/api/goals', { headers })).json()).toMatchObject([
    { name: vacation, targetAmount: 800 }
  ])
  await expect(balance).toHaveText('$152.66')
  await expect(purchase).toHaveCount(1)
  await expect(page.getByText(salary, { exact: true })).toHaveCount(1)
  await expect(page.getByText(remote, { exact: true })).toHaveCount(1)
  await openPanel()
  await expect(panel).toContainText('No pending changes.')
  expect(errors).toEqual([])
})

test('account Total exclusion saves from its switch and persists after reload', async ({
  page
}, info) => {
  test.setTimeout(75_000)
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Total owner',
      email: `total-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}` }
  expect(
    (
      await page.request.put(`/api/accounts/main-${user.id}`, {
        headers,
        data: { openingBalance: 1000, mutationId: randomUUID(), editedAt: new Date().toISOString() }
      })
    ).status()
  ).toBe(200)
  expect(
    (
      await page.request.post('/api/accounts', {
        headers,
        data: { id: `cash-${user.id}`, name: 'Cash', openingBalance: 200 }
      })
    ).status()
  ).toBe(201)
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const category = categories.find((item: { type: string }) => item.type === 'Expense')
  for (const [accountId, amount, comment] of [
    [`main-${user.id}`, 10, 'Main expense'],
    [`cash-${user.id}`, 20, 'Cash expense']
  ]) {
    expect(
      (
        await page.request.post('/api/transactions', {
          headers,
          data: {
            clientId: randomUUID(),
            accountId,
            categoryId: category.id,
            type: 'Expense',
            amount,
            comment
          }
        })
      ).status()
    ).toBe(201)
    expect(
      (
        await page.request.post('/api/budgets', {
          headers,
          data: {
            clientId: randomUUID(),
            accountId,
            categoryId: category.id,
            amount: 100,
            period: 'MONTH'
          }
        })
      ).status()
    ).toBe(201)
  }
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/')
  await expect(page.locator('.dashboard-total')).toHaveText('$1,170.00')
  await page.goto('/accounts')
  await page.getByRole('button', { name: 'Edit Cash', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: 'Edit account', exact: true })
  await dialog.getByLabel('Do not include in total balance', { exact: true }).check()
  await dialog.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.goto('/')
  await expect(page.locator('.dashboard-total')).toHaveText('$990.00')
  await page
    .getByRole('group', { name: 'Dashboard period', exact: true })
    .getByRole('button', { name: 'Month', exact: true })
    .click()
  await expect(page.getByText('Main expense', { exact: true })).toBeVisible()
  await expect(page.getByText('Cash expense', { exact: true })).toHaveCount(0)
  await expect(page.locator('.budget-summary-label')).toHaveText([/Main/])
  const summaryResponse = await page.request.get('/api/dashboard/summary', { headers })
  expect(summaryResponse.status()).toBe(200)
  expect(await summaryResponse.json()).toMatchObject({
    globalBalance: 990,
    totalExpense: 10,
    transactionCount: 1
  })
  await page.reload()
  await expect(page.locator('.dashboard-total')).toHaveText('$990.00')
  await page
    .getByRole('group', { name: 'Dashboard period', exact: true })
    .getByRole('button', { name: 'Month', exact: true })
    .click()
  await page.locator('.balance-select').click()
  await page.getByRole('option', { name: 'Cash', exact: true }).click()
  await expect(page.locator('.dashboard-total')).toHaveText('$180.00')
  await expect(page.getByText('Cash expense', { exact: true })).toBeVisible()
  await expect(page.getByText('Main expense', { exact: true })).toHaveCount(0)
  await expect(page.locator('.budget-summary-label')).toHaveText([/\$80\.00 left/])
  await page.locator('.balance-select').click()
  await page.getByRole('option', { name: 'Total', exact: true }).click()
  await page.goto('/transactions?period=month&type=Expense')
  await expect(page.getByText('Main expense', { exact: true }).first()).toBeVisible()
  await expect(page.getByText('Cash expense', { exact: true }).first()).toBeVisible()
  await page.goto('/accounts')
  await page.getByRole('button', { name: 'Edit Cash', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'Edit account', exact: true })
  await expect(dialog.getByLabel('Do not include in total balance', { exact: true })).toBeChecked()
  await dialog.getByLabel('Do not include in total balance', { exact: true }).uncheck()
  await dialog.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.goto('/')
  await expect(page.locator('.dashboard-total')).toHaveText('$1,170.00')
})

test('recurring rule edits reach the API online and after offline replay', async ({
  page,
  context
}, info) => {
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Recurring edit owner',
      email: `recurring-edit-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}` }
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const category = categories.find((item: { type: string }) => item.type === 'Expense')
  const created = await page.request.post('/api/recurring', {
    headers,
    data: {
      accountId: `main-${user.id}`,
      clientId: randomUUID(),
      categoryId: category.id,
      type: 'Expense',
      description: 'Original rent',
      amount: 10,
      frequency: 'MONTH',
      interval: 1,
      startDate: '2090-01-01'
    }
  })
  expect(created.status()).toBe(201)
  const rule = await created.json()
  const readRule = async () => {
    const response = await page.request.get('/api/recurring', { headers })
    expect(response.status()).toBe(200)
    return (await response.json()).find((item: { id: number }) => item.id === rule.id)
  }
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/recurring')
  const edit = async (before: string, after: string, amount: string) => {
    await page.getByRole('button', { name: `Edit ${before}`, exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Edit Recurring Rule', exact: true })
    const comment = dialog.getByLabel('Comment', { exact: true })
    await comment.fill(after)
    await expect(comment).toHaveValue(after)
    await dialog.getByLabel('Amount', { exact: true }).fill(amount)
    await dialog.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(dialog).not.toBeVisible()
  }
  await edit('Original rent', 'Online rent', '25.50')
  await expect.poll(readRule).toMatchObject({ description: 'Online rent', amount: 25.5 })
  await context.setOffline(true)
  await edit('Online rent', 'Offline rent', '31.75')
  await expect(page.getByText('1 change waiting to sync.', { exact: false })).toHaveCount(0)
  const pending = await page.evaluate((path: string) => {
    const queue: { path: string; method: string; body: string }[] = JSON.parse(
      localStorage.getItem('porkex_outbox') || '[]'
    )
    const entry = queue.find(item => item.path === path && item.method === 'PUT')
    return entry ? JSON.parse(entry.body) : null
  }, `/recurring/${rule.id}`)
  expect(pending).toMatchObject({ description: 'Offline rent', amount: 31.75 })
  expect(await readRule()).toMatchObject({ description: 'Online rent', amount: 25.5 })
  await context.setOffline(false)
  await expect.poll(readRule).toMatchObject({ description: 'Offline rent', amount: 31.75 })
  await expect(page.getByRole('button', { name: 'Edit Offline rent', exact: true })).toBeVisible()
})

test('recurring account filters preserve history and rule cards show their account with balanced gaps', async ({
  page
}, info) => {
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Recurring owner',
      email: `recurring-account-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}` }
  const cash = randomUUID()
  expect(
    (
      await page.request.post('/api/accounts', {
        headers,
        data: { id: cash, name: 'Cash', openingBalance: 0 }
      })
    ).status()
  ).toBe(201)
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const salary = categories.find((category: { type: string }) => category.type === 'Income')
  const food = categories.find((category: { type: string }) => category.type === 'Expense')
  for (const [accountId, description] of [
    [`main-${user.id}`, 'Main salary'],
    [cash, 'Cash salary'],
    [`main-${user.id}`, 'Weekly lunch']
  ]) {
    const created = await page.request.post('/api/recurring', {
      headers,
      data: {
        clientId: randomUUID(),
        accountId,
        categoryId: description === 'Weekly lunch' ? food.id : salary.id,
        description,
        type: description === 'Weekly lunch' ? 'Expense' : 'Income',
        amount: 100,
        frequency: 'MONTH',
        interval: 1,
        startDate: '2090-01-01',
        endDate: null,
        active: true
      }
    })
    expect(created.status()).toBe(201)
    if (description === 'Main salary') {
      const rule = await created.json()
      expect(
        (
          await page.request.put(`/api/recurring/${rule.id}/occurrences/2090-01-01`, {
            headers,
            data: {
              kind: 'EDIT',
              amount: 125,
              comment: 'Next salary',
              categoryId: salary.id,
              tagIds: []
            }
          })
        ).status()
      ).toBe(200)
    }
  }
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/recurring')
  await expect(page.getByText('Weekly lunch', { exact: true })).toBeVisible()
  await expect(page.getByText('Main salary', { exact: true })).toHaveCount(0)
  const toggle = page.getByRole('group', { name: 'Recurring type', exact: true })
  await toggle.getByRole('button', { name: 'Income', exact: true }).click()
  await expect(page.getByText('Weekly lunch', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Main salary', { exact: true })).toBeVisible()
  await expect(page.getByText('Cash salary', { exact: true })).toBeVisible()
  const card = page.locator('.recurring-rule-content').filter({ hasText: 'Main salary' })
  await expect(card).toContainText(`${salary.name} · Main · Every month`)
  for (const width of [320, 480, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await expect(page.getByRole('combobox', { name: 'Account', exact: true })).toBeVisible()
    await expect
      .poll(() =>
        card.evaluate(element => {
          const children = [...element.children]
          return children
            .slice(1)
            .every(
              (child, index) =>
                Math.abs(
                  child.getBoundingClientRect().top -
                    children[index]!.getBoundingClientRect().bottom -
                    12
                ) < 1
            )
        })
      )
      .toBe(true)
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true)
    await page.screenshot({
      path: info.outputPath(`recurring-account-${width}.png`),
      fullPage: true,
      animations: 'disabled'
    })
  }
  await page.locator('.account-filter').click()
  await page.getByRole('option', { name: 'Cash', exact: true }).click()
  await expect(page).toHaveURL(/account=cash/)
  await expect(page.getByText('Main salary', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Cash salary', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('combobox', { name: 'Account', exact: true })).toHaveValue('Cash')
  await page.getByRole('button', { name: 'New Rule', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New Recurring Rule', exact: true })
  await expect(
    dialog
      .getByRole('group', { name: 'Rule type', exact: true })
      .getByRole('button', { name: 'Income', exact: true })
  ).toHaveClass(/\bv-btn--active\b/)
  await expect(dialog.getByRole('combobox', { name: 'Account', exact: true })).toHaveValue('Cash')
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click()
  await page
    .locator('.account-filter')
    .getByRole('button', { name: 'Clear Account', exact: true })
    .click()
  await expect(page).toHaveURL(/\/recurring\?type=Income$/)
  await expect(page.getByText('Main salary', { exact: true })).toBeVisible()
  await page.goBack()
  await expect(page).toHaveURL(/account=cash/)
  await expect(page.getByText('Main salary', { exact: true })).toHaveCount(0)
})

test('Retry confirms a queued account restoration before its blocked balance deletion', async ({
  page
}, info) => {
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Restore owner',
      email: `restore-blocked-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}` }
  const cash = randomUUID()
  expect(
    (
      await page.request.post('/api/accounts', {
        headers,
        data: { id: cash, name: 'Blocked Cash', openingBalance: 50 }
      })
    ).status()
  ).toBe(201)
  for (const data of [{ balance: 0 }, { archived: true }]) {
    expect(
      (
        await page.request.put(`/api/accounts/${cash}`, {
          headers,
          data: { ...data, mutationId: randomUUID(), editedAt: new Date().toISOString() }
        })
      ).status()
    ).toBe(200)
  }
  const history = await (await page.request.get('/api/accounts/movements', { headers })).json()
  const adjustment = history.items.find(
    (row: { kind: string }) => row.kind === 'balance-adjustment'
  )
  await page.addInitScript(
    ({ token, user, adjustment }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
      if (!sessionStorage.getItem('restore-test-seeded')) {
        localStorage.setItem(
          'porkex_outbox',
          JSON.stringify([
            {
              id: crypto.randomUUID(),
              userId: user.id,
              method: 'DELETE',
              path: `/accounts/balance-adjustments/${encodeURIComponent(adjustment.id)}`,
              body: null,
              createdAt: Date.now(),
              attempts: 0,
              status: 'pending'
            }
          ])
        )
        sessionStorage.setItem('restore-test-seeded', 'true')
      }
    },
    { token, user, adjustment }
  )
  await page.goto('/accounts')
  const pending = page.getByRole('dialog', { name: 'Pending Changes' })
  await expect(pending.getByRole('alert')).toContainText('Sync conflict')
  await expect(pending).toContainText('Restore the archived account before changing its balance.')
  await pending.getByRole('button', { name: 'Close dialog' }).click()
  await page.getByRole('button', { name: 'Restore Blocked Cash', exact: true }).click()
  await page
    .getByRole('dialog', { name: 'Restore account?', exact: true })
    .getByRole('button', { name: 'Restore', exact: true })
    .click()
  await expect(page.getByText('Restoration pending', { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByText('Restoration pending', { exact: true })).toBeVisible()
  // The blocked deletion is first, followed by its queued restore prerequisite.
  await pending.getByRole('button', { name: 'Retry', exact: true }).first().click()
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(localStorage.getItem('porkex_outbox') || '[]').length)
    )
    .toBe(0)
  await expect(page.getByText('Restoration pending', { exact: true })).toHaveCount(0)
  const accounts = await (await page.request.get('/api/accounts', { headers })).json()
  expect(accounts.find((row: { id: string }) => row.id === cash)).toMatchObject({
    archived: false,
    balance: 50
  })
})

test('account movements support durable Undo and refresh balances after deletion completes', async ({
  page
}, info) => {
  test.setTimeout(60_000)
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Undo owner',
      email: `account-undo-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}` }
  const cash = randomUUID()
  expect(
    (
      await page.request.put(`/api/accounts/main-${user.id}`, {
        headers,
        data: { openingBalance: 100, mutationId: randomUUID(), editedAt: new Date().toISOString() }
      })
    ).status()
  ).toBe(200)
  expect(
    (
      await page.request.post('/api/accounts', {
        headers,
        data: { id: cash, name: 'Undo Cash', openingBalance: 50 }
      })
    ).status()
  ).toBe(201)
  expect(
    (
      await page.request.post('/api/transfers', {
        headers,
        data: {
          id: randomUUID(),
          sourceId: `main-${user.id}`,
          destinationId: cash,
          amount: 20,
          comment: '',
          date: new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' })
        }
      })
    ).status()
  ).toBe(201)
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/accounts')
  const history = async () =>
    (await (await page.request.get('/api/accounts/movements', { headers })).json()).items
  for (const [label, title, kind] of [
    ['Delete transfer from Main to Undo Cash', 'Delete transfer?', 'transfer'],
    ['Delete balance adjustment for Undo Cash', 'Delete balance adjustment?', 'opening-balance']
  ]) {
    const remove = page.getByRole('button', { name: label, exact: true })
    const cashCard = page
      .locator('.v-card')
      .filter({ has: page.getByText('Undo Cash', { exact: true }) })
      .first()
    const before = kind === 'transfer' ? '$70.00' : '$50.00'
    const after = kind === 'transfer' ? '$50.00' : '$0.00'
    await expect(cashCard.getByText(before, { exact: true })).toBeVisible()
    await remove.click()
    await page
      .getByRole('dialog', { name: title, exact: true })
      .getByRole('button', { name: 'Delete', exact: true })
      .click()
    await expect(remove).toHaveCount(0)
    await expect(cashCard.getByText(after, { exact: true })).toBeVisible()
    await expect(cashCard.getByRole('status')).toContainText('pending')
    expect(
      (await history()).some(
        (row: { kind: string; accountId: string }) =>
          row.kind === kind && (kind === 'transfer' || row.accountId === cash)
      )
    ).toBe(true)
    await page.reload()
    await expect(cashCard.getByText(after, { exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Undo', exact: true }).click()
    await expect(remove).toBeVisible()
    await expect(cashCard.getByText(before, { exact: true })).toBeVisible()
    await expect(cashCard.getByRole('status')).toHaveCount(0)
    await remove.click()
    const deleted = page.waitForResponse(
      response =>
        response.request().method() === 'DELETE' &&
        response
          .url()
          .includes(kind === 'transfer' ? '/api/transfers/' : '/api/accounts/balance-adjustments/')
    )
    await page
      .getByRole('dialog', { name: title, exact: true })
      .getByRole('button', { name: 'Delete', exact: true })
      .click()
    expect((await deleted).ok()).toBe(true)
    await expect
      .poll(async () =>
        (await history()).some(
          (row: { kind: string; accountId: string }) =>
            row.kind === kind && (kind === 'transfer' || row.accountId === cash)
        )
      )
      .toBe(false)
    await expect(
      cashCard.getByText(kind === 'transfer' ? '$50.00' : '$0.00', { exact: true })
    ).toBeVisible()
  }
})

test('account action errors stay inside their dialog and clear between actions', async ({
  page
}, info) => {
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Adjustment owner',
      email: `adjustment-errors-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}` }
  const accountId = randomUUID()
  expect(
    (
      await page.request.post('/api/accounts', {
        headers,
        data: { id: accountId, name: 'Archived Cash', openingBalance: 50 }
      })
    ).status()
  ).toBe(201)
  for (const data of [{ balance: 0 }, { archived: true }]) {
    expect(
      (
        await page.request.put(`/api/accounts/${accountId}`, {
          headers,
          data: { ...data, mutationId: randomUUID(), editedAt: new Date().toISOString() }
        })
      ).status()
    ).toBe(200)
  }
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/accounts')
  const message = 'Restore the archived account before changing its balance.'
  const deleteButton = page
    .getByRole('button', { name: 'Delete balance adjustment for Archived Cash', exact: true })
    .first()
  await deleteButton.click()
  const confirmation = page.getByRole('dialog', { name: 'Delete balance adjustment?', exact: true })
  await confirmation.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(confirmation.getByRole('alert')).toHaveText(message)
  await expect(page.getByRole('alert')).toHaveCount(1)
  await page.screenshot({ path: info.outputPath('delete-adjustment-error.png'), fullPage: true })
  await confirmation.getByRole('button', { name: 'Cancel', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveCount(0)
  await page
    .getByRole('button', { name: 'Edit balance adjustment for Archived Cash', exact: true })
    .first()
    .click()
  const edit = page.getByRole('dialog', { name: 'Edit balance adjustment', exact: true })
  await expect(edit.getByRole('alert')).toHaveCount(0)
  await edit.getByLabel('Adjusted balance', { exact: true }).fill('300')
  await edit.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(edit.getByRole('alert')).toHaveText(message)
  await expect(page.getByRole('alert')).toHaveCount(1)
  page.once('dialog', dialog => dialog.accept())
  await edit.getByRole('button', { name: 'Close dialog', exact: true }).click()
  await deleteButton.click()
  await expect(confirmation.getByRole('alert')).toHaveCount(0)
})

test('analytics account filters scope every chart and survive history at narrow widths', async ({
  page
}, info) => {
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Analytics owner',
      email: `analytics-scope-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}` }
  const cash = randomUUID()
  expect(
    (
      await page.request.post('/api/accounts', {
        headers,
        data: { id: cash, name: 'Analytics Cash', openingBalance: 100 }
      })
    ).status()
  ).toBe(201)
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const expense = categories.find((category: { type: string }) => category.type === 'Expense')
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' })
  expect(
    (
      await page.request.post('/api/transactions', {
        headers,
        data: { accountId: cash, categoryId: expense.id, type: 'Expense', amount: 10, date: day }
      })
    ).status()
  ).toBe(201)
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/analytics')
  await page.locator('.account-filter').click()
  await page.getByRole('option', { name: 'Analytics Cash', exact: true }).click()
  await expect(page).toHaveURL(/account=analytics-cash/)
  const comparison = page.getByRole('region', { name: 'Category Comparison', exact: true })
  await expect(comparison.getByText(expense.name, { exact: true })).toBeVisible()
  for (const width of [320, 480, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    await expect
      .poll(() =>
        page
          .locator('.account-filter')
          .evaluate(element => Math.round(element.getBoundingClientRect().width))
      )
      .toBe(width < 600 ? 180 : 200)
    await expect(page.getByRole('combobox', { name: 'Account', exact: true })).toBeVisible()
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)
    ).toBe(true)
    await page.evaluate(() => window.scrollTo(0, 0))
    let previousPixels = ''
    let stableFrames = 0
    await expect
      .poll(async () => {
        const pixels = await page
          .locator('canvas')
          .evaluateAll(nodes =>
            nodes.map(node => (node as HTMLCanvasElement).toDataURL()).join('|')
          )
        stableFrames = pixels === previousPixels ? stableFrames + 1 : 0
        previousPixels = pixels
        return stableFrames
      })
      .toBeGreaterThanOrEqual(2)
    await page.screenshot({
      path: info.outputPath(`analytics-account-${width}.png`),
      fullPage: true,
      animations: 'disabled'
    })
  }
  await page.locator('.account-filter').click()
  await page.getByRole('option', { name: 'Main', exact: true }).click()
  await expect(comparison.getByText(expense.name, { exact: true })).toHaveCount(0)
  await page.goBack()
  await expect(page).toHaveURL(/account=analytics-cash/)
  await expect(comparison.getByText(expense.name, { exact: true })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('combobox', { name: 'Account', exact: true })).toHaveValue(
    'Analytics Cash'
  )
  await comparison
    .getByRole('group', { name: 'Comparison type', exact: true })
    .getByRole('button', { name: 'Income', exact: true })
    .click()
  await expect(page).toHaveURL(/comparisonType=Income/)
  await expect(page.getByRole('combobox', { name: 'Account', exact: true })).toHaveValue(
    'Analytics Cash'
  )
  await page.goBack()
  await expect(
    comparison
      .getByRole('group', { name: 'Comparison type', exact: true })
      .getByRole('button', { name: 'Expense', exact: true })
  ).toHaveClass(/\bv-btn--active\b/)
})

for (const committed of [false, true])
  test(`an uncertain CSV import recovers after closing and reloading (${committed ? 'committed' : 'not committed'})`, async ({
    page
  }, info) => {
    const registration = await page.request.post('/auth/register', {
      data: {
        name: 'Receipt owner',
        email: `receipt-${committed}-${info.project.name}@example.test`,
        password: 'secret123'
      }
    })
    const { token, user } = await registration.json()
    await page.addInitScript(
      ({ token, user }) => {
        localStorage.setItem('porkex_token', token)
        localStorage.setItem('porkex_user', JSON.stringify(user))
      },
      { token, user }
    )
    await page.goto('/settings')
    await page.getByRole('button', { name: 'Import CSV', exact: true }).click()
    const modal = page.getByRole('dialog', { name: 'Import Transactions', exact: true })
    const csv =
      'Date;Type;Account;Category;Tags;Comment;Amount\n2020-01-01;Income;Main;Salary;;Lost CSV response;12.34'
    await modal
      .locator('input[type=file]')
      .setInputFiles({ name: 'receipt.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
    await page.route(
      '**/api/transactions/import',
      async route => {
        if (committed) await route.fetch()
        await route.abort('failed')
      },
      { times: 1 }
    )
    await modal.getByRole('button', { name: 'Import 1 transactions', exact: true }).click()
    await expect(
      modal.getByText('The outcome could not be confirmed.', { exact: false })
    ).toBeVisible()
    expect(
      await page.evaluate(
        id => JSON.parse(localStorage.getItem(`porkex_csv_import_${id}`) || 'null')?.importId,
        user.id
      )
    ).toBeTruthy()
    page.once('dialog', dialog => dialog.accept())
    await modal.getByRole('button', { name: 'Close dialog', exact: true }).click()
    await page.reload()
    await page.getByRole('button', { name: 'Import CSV', exact: true }).click()
    if (!committed) {
      await expect(
        modal.getByText('A previous import needs confirmation.', { exact: false })
      ).toBeVisible()
      const originalId = await page.evaluate(
        id => JSON.parse(localStorage.getItem(`porkex_csv_import_${id}`)!).importId,
        user.id
      )
      await modal
        .locator('input[type=file]')
        .setInputFiles({ name: 'wrong.csv', mimeType: 'text/csv', buffer: Buffer.from(csv + '\n') })
      await expect(modal.getByText('Select the original CSV file', { exact: false })).toBeVisible()
      await modal
        .locator('input[type=file]')
        .setInputFiles({ name: 'receipt.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
      expect(
        await page.evaluate(
          id => JSON.parse(localStorage.getItem(`porkex_csv_import_${id}`)!).importId,
          user.id
        )
      ).toBe(originalId)
      await modal.getByRole('button', { name: 'Retry confirmation', exact: true }).click()
    }
    await expect(page.getByText('Imported 1 transactions.', { exact: true })).toBeVisible()
    const rows = await (
      await page.request.get('/api/transactions?search=Lost%20CSV%20response', {
        headers: { Authorization: `Bearer ${token}` }
      })
    ).json()
    expect(rows.total).toBe(1)
    expect(
      await page.evaluate(id => localStorage.getItem(`porkex_csv_import_${id}`), user.id)
    ).toBeNull()
  })

test('CSV backup previews, imports, detects duplicates and exports filtered or complete history', async ({
  page
}, info) => {
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'CSV owner',
      email: `csv-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  const { token, user } = await registration.json()
  await page.addInitScript(
    ({ token, user }) => {
      if (sessionStorage.getItem('csv-initialized')) return
      sessionStorage.setItem('csv-initialized', 'yes')
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  const csv = [
    'Date;Type;Account;Category;Tags;Comment;Amount',
    '2020-01-01;Income;Main;Salary;;;100.00',
    '2020-01-02;Expense;Pocket;Snacks;Daily;Coffee;4.75',
    '2020-01-02;Expense;Pocket;Snacks;Daily;Coffee;4.75',
    ...Array.from(
      { length: 15 },
      (_, index) => `2020-01-01;Income;Main;Salary;;Entry ${index};1.00`
    )
  ].join('\n')
  await page.goto('/settings')
  const cards = page.locator('.v-card').filter({ has: page.getByText('Backup', { exact: true }) })
  await cards.getByRole('button', { name: 'Import CSV', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'Import Transactions', exact: true })
  await expect(modal.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0)
  await modal
    .locator('input[type=file]')
    .setInputFiles({ name: 'empty.csv', mimeType: 'text/csv', buffer: Buffer.from('') })
  await expect(modal.getByText('The CSV file is empty.', { exact: true })).toBeVisible()
  await modal
    .locator('input[type=file]')
    .setInputFiles({ name: 'history.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  await expect(modal.getByText('Transaction Preview', { exact: true })).toBeVisible()
  await expect(modal.getByText('17 of 18 selected', { exact: true })).toBeVisible()
  await expect(modal.locator('tbody tr')).toHaveCount(15)
  await expect(modal.locator('.v-pagination')).toBeVisible()
  await expect(modal.getByText('1 possible duplicates', { exact: true })).toBeVisible()
  await expect(modal.getByText('Items per page:', { exact: true })).toHaveCount(0)
  await modal.screenshot({ path: info.outputPath('csv-import.png'), animations: 'disabled' })
  await expect(
    modal.getByText('Historical imports can leave accounts with negative balances.', {
      exact: false
    })
  ).toBeVisible()
  await expect
    .poll(
      async () =>
        (
          await (
            await page.request.get('/api/transactions', {
              headers: { Authorization: `Bearer ${token}` }
            })
          ).json()
        ).total
    )
    .toBe(0)
  await modal.getByRole('button', { name: 'Import 17 transactions', exact: true }).click()
  await expect(modal).not.toBeVisible()
  await cards.getByRole('button', { name: 'Import CSV', exact: true }).click()
  await modal
    .locator('input[type=file]')
    .setInputFiles({ name: 'history.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
  await expect(modal.getByText('0 of 18 selected', { exact: true })).toBeVisible()
  await expect(
    modal.getByRole('button', { name: 'Import transactions', exact: true })
  ).toBeDisabled()
  page.once('dialog', dialog => dialog.accept())
  await modal.getByRole('button', { name: 'Close dialog', exact: true }).click()
  await cards.getByRole('button', { name: 'Export CSV', exact: true }).click()
  const exportModal = page.getByRole('dialog', { name: 'Export Transactions', exact: true })
  await expect(
    exportModal.getByText('Entire history, from start to finish', { exact: true })
  ).toBeVisible()
  await expect(exportModal.getByText('Income and Expense', { exact: true })).toBeVisible()
  const downloadEvent = page.waitForEvent('download')
  await exportModal.getByRole('button', { name: 'Export CSV', exact: true }).click()
  const download = await downloadEvent
  expect(download.suggestedFilename()).toMatch(/^porkex-backup-\d{4}-\d{2}-\d{2}\.csv$/)
  const content = await readFile((await download.path())!, 'utf8')
  expect(content).toContain('2020-01-01;Income;Main;Salary;;;100.00')
  expect(content).toContain('2020-01-02;Expense;Pocket;Snacks;Daily;Coffee;4.75')
  await page.goto('/transactions?period=custom&from=2020-01-02&to=2020-01-02&type=Expense')
  await page.getByRole('button', { name: 'Export CSV', exact: true }).click()
  await expect(exportModal.getByText('2020-01-02 — 2020-01-02', { exact: true })).toBeVisible()
  const filteredDownload = page.waitForEvent('download')
  await exportModal.getByRole('button', { name: 'Export CSV', exact: true }).click()
  const filteredContent = await readFile((await (await filteredDownload).path())!, 'utf8')
  expect(filteredContent).toContain('Coffee;4.75')
  expect(filteredContent).not.toContain(';Income;')
  await page.goto('/accounts')
  await page.getByRole('button', { name: 'Edit Pocket', exact: true }).click()
  const accountModal = page.getByRole('dialog', { name: 'Edit account', exact: true })
  await expect(accountModal.getByLabel('Current balance', { exact: true })).toHaveValue('-4.75')
  await accountModal.getByLabel('Name', { exact: true }).fill('Pocket Saved')
  await accountModal.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(accountModal).not.toBeVisible()
  const accounts = await (
    await page.request.get('/api/accounts', { headers: { Authorization: `Bearer ${token}` } })
  ).json()
  expect(
    accounts.find((account: { name: string }) => account.name === 'Pocket Saved').balance
  ).toBe(-4.75)
})

test('Danger Zone confirmation revokes the phone session and preserves its offline changes', async ({
  page,
  browser
}, info) => {
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Session owner',
      email: `sessions-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  const { token, user } = await registration.json()
  await page.request.put(`/api/accounts/main-${user.id}`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { openingBalance: 1000, mutationId: randomUUID(), editedAt: new Date().toISOString() }
  })
  const init = ({ token, user }: { token: string; user: object }) => {
    if (sessionStorage.getItem('sessions-initialized')) return
    sessionStorage.setItem('sessions-initialized', 'yes')
    localStorage.setItem('porkex_token', token)
    localStorage.setItem('porkex_user', JSON.stringify(user))
  }
  await page.addInitScript(init, { token, user })
  const phone = await browser.newContext({
    timezoneId: 'America/Lima',
    baseURL: info.project.use.baseURL
  })
  try {
    await phone.addInitScript(init, { token, user })
    const mobile = await phone.newPage()
    await mobile.goto('/transactions')
    await quickAction(mobile, 'Expense')
    const draft = mobile.getByRole('dialog')
    await draft.getByLabel('Amount', { exact: true }).fill('13')
    await draft.getByLabel('Comment (optional)', { exact: true }).fill('Offline phone change')
    await draft.locator('.v-select').filter({ hasText: 'Category' }).click()
    await mobile.getByRole('option', { name: 'Food', exact: true }).click()
    await phone.setOffline(true)
    await draft.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(draft).not.toBeVisible()
    await expect
      .poll(() =>
        mobile.evaluate(() => JSON.parse(localStorage.getItem('porkex_outbox') || '[]').length)
      )
      .toBe(1)
    await page.goto('/settings')
    await page.getByLabel('Display Name', { exact: true }).fill('Unsaved display name')
    const button = page.getByRole('button', { name: 'Log Out All Sessions', exact: true })
    const logout = page.getByRole('button', { name: 'Log Out', exact: true })
    await expect(button).toBeVisible()
    expect((await button.boundingBox())!.y).toBeLessThan((await logout.boundingBox())!.y)
    let revocations = 0
    page.on('request', request => {
      if (request.url().endsWith('/api/sessions/revoke')) revocations++
    })
    await button.click()
    const modal = page.getByRole('dialog', { name: 'Log out all other sessions?', exact: true })
    await expect(modal.getByText(/This browser will stay signed in/)).toBeVisible()
    await modal.getByRole('button', { name: 'Cancel', exact: true }).click()
    expect(revocations).toBe(0)
    await button.click()
    await modal.getByRole('button', { name: 'Confirm', exact: true }).click()
    await expect(modal).not.toBeVisible()
    await expect(page.getByLabel('Display Name', { exact: true })).toHaveValue(
      'Unsaved display name'
    )
    expect(revocations).toBe(1)
    const replacement = await page.evaluate(() => localStorage.getItem('porkex_token'))
    expect(replacement).not.toBe(token)
    expect(
      (
        await page.request.get('/api/profile', {
          headers: { Authorization: `Bearer ${replacement}` }
        })
      ).status()
    ).toBe(200)
    expect(
      (
        await page.request.get('/api/profile', { headers: { Authorization: `Bearer ${token}` } })
      ).status()
    ).toBe(401)
    await phone.setOffline(false)
    await mobile.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect(mobile).toHaveURL(/\/login/)
    expect(
      await mobile.evaluate(() => JSON.parse(localStorage.getItem('porkex_outbox') || '[]').length)
    ).toBe(1)
    // Sign in through the real API and let this device resume its own saved queue.
    const login = await page.request.post('/auth/login', {
      data: { email: user.email, password: 'secret123' }
    })
    const signedIn = await login.json()
    await mobile.evaluate(
      ({ token, user }) => {
        localStorage.setItem('porkex_token', token)
        localStorage.setItem('porkex_user', JSON.stringify(user))
      },
      { token: signedIn.token, user }
    )
    await mobile.goto('/transactions')
    await mobile.evaluate(() => window.dispatchEvent(new Event('online')))
    await expect
      .poll(() =>
        mobile.evaluate(() => JSON.parse(localStorage.getItem('porkex_outbox') || '[]').length)
      )
      .toBe(0)
    const rows = await (
      await page.request.get('/api/transactions', {
        headers: { Authorization: `Bearer ${replacement}` }
      })
    ).json()
    expect(
      rows.items.filter((row: { comment: string }) => row.comment === 'Offline phone change')
    ).toHaveLength(1)
  } finally {
    await phone.close()
  }
})

test('changing the password rotates the token without leaving Settings', async ({ page }, info) => {
  const registered = await page.request.post('/auth/register', {
    data: {
      name: 'Password owner',
      email: `password-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  const { token, user } = await registered.json()
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/settings')
  await page.getByLabel('Current Password', { exact: true }).fill('secret123')
  await page.getByLabel('New Password', { exact: true }).fill('changed123')
  await page.getByLabel('Confirm New Password', { exact: true }).fill('changed123')
  await page.getByRole('button', { name: 'Update Password', exact: true }).click()
  await expect(
    page.getByText('Password updated. Other sessions have been logged out.', { exact: true })
  ).toBeVisible()
  await expect(page).toHaveURL(/\/settings$/)
  const replacement = await page.evaluate(() => localStorage.getItem('porkex_token'))
  expect(replacement).not.toBe(token)
  expect(
    (
      await page.request.get('/api/profile', {
        headers: { Authorization: `Bearer ${replacement}` }
      })
    ).status()
  ).toBe(200)
  expect(
    (
      await page.request.get('/api/profile', { headers: { Authorization: `Bearer ${token}` } })
    ).status()
  ).toBe(401)
})

test('correcting the device clock retries the same edit through the real API', async ({
  page
}, info) => {
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Clock owner',
      email: `clock-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}`, 'X-Porkex-Time-Zone': 'America/Lima' }
  expect(
    (
      await page.request.put(`/api/accounts/main-${user.id}`, {
        headers,
        data: { openingBalance: 1000, mutationId: randomUUID(), editedAt: new Date().toISOString() }
      })
    ).status()
  ).toBe(200)
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const categoryId = categories.find((item: { type: string }) => item.type === 'Expense').id
  const movement = await (
    await page.request.post('/api/transactions', {
      headers,
      data: { amount: 10, type: 'Expense', categoryId, comment: 'Clock correction' }
    })
  ).json()
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/transactions')
  await page.getByRole('button', { name: 'Edit Clock correction', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Amount', { exact: true }).fill('20')
  await page.clock.setFixedTime(new Date(Date.now() + 3_600_000))
  const rejected = page.waitForResponse(
    response =>
      response.url().endsWith(`/api/transactions/${movement.id}`) &&
      response.request().method() === 'PUT'
  )
  await dialog.getByRole('button', { name: 'Update', exact: true }).click()
  expect((await rejected).status()).toBe(400)
  expect(await (await rejected).json()).toMatchObject({ code: 'DEVICE_CLOCK_AHEAD' })
  await expect(dialog.getByText(/The device clock is ahead/)).toBeVisible()
  await page.clock.setFixedTime(new Date())
  await dialog.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  const rows = await (await page.request.get('/api/transactions', { headers })).json()
  expect(rows.items).toHaveLength(1)
  expect(rows.items[0]).toMatchObject({ id: movement.id, amount: 20 })
})

test('lost catalog responses replay through the real API without blocking the queue', async ({
  page
}, info) => {
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token!)
      localStorage.setItem('porkex_user', user!)
    },
    { token: process.env.PORKEX_TEST_TOKEN, user: process.env.PORKEX_TEST_USER }
  )
  const headers = { Authorization: `Bearer ${process.env.PORKEX_TEST_TOKEN}` }
  const keys = new Map<string, string[]>()
  for (const path of ['categories', 'budgets'])
    await page.route(`**/api/${path}`, async route => {
      if (route.request().method() !== 'POST') return route.continue()
      const sent = keys.get(path) ?? []
      sent.push(route.request().postDataJSON().clientId)
      keys.set(path, sent)
      if (sent.length === 1) {
        const response = await route.fetch()
        expect(response.status()).toBe(201)
        return route.abort('failed')
      }
      return route.continue()
    })
  const name = `Replay ${info.project.name}`
  await page.goto('/categories')
  await page.getByRole('button', { name: 'New Category', exact: true }).click()
  let dialog = page.getByRole('dialog')
  await dialog.getByLabel('Name', { exact: true }).fill(name)
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(localStorage.getItem('porkex_outbox') || '[]').length)
    )
    .toBe(0)
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const matching = categories.filter((category: { name: string }) => category.name === name)
  expect(matching).toHaveLength(1)
  await page.goto('/budgets')
  await page.getByRole('button', { name: 'New Budget', exact: true }).click()
  dialog = page.getByRole('dialog')
  await dialog.getByLabel('Budget amount', { exact: true }).fill('50')
  await dialog.locator('.v-select').filter({ hasText: 'Category' }).click()
  await page.getByRole('option', { name, exact: true }).click()
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(localStorage.getItem('porkex_outbox') || '[]').length)
    )
    .toBe(0)
  const result = await (await page.request.get('/api/budgets', { headers })).json()
  expect(
    result.budgets.filter((budget: { categoryId: number }) => budget.categoryId === matching[0].id)
  ).toHaveLength(1)
  for (const sent of keys.values()) {
    expect(sent.length).toBeGreaterThanOrEqual(2)
    expect(new Set(sent).size).toBe(1)
  }
})

test('delayed phone edit prompts before discarding it and keeps a newer server edit', async ({
  page,
  context
}, info) => {
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Sync owner',
      email: `sync-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}`, 'X-Porkex-Time-Zone': 'America/Lima' }
  expect(
    (
      await page.request.put(`/api/accounts/main-${user.id}`, {
        headers,
        data: { openingBalance: 1000, mutationId: randomUUID(), editedAt: new Date().toISOString() }
      })
    ).status()
  ).toBe(200)
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const categoryId = categories.find((item: { type: string }) => item.type === 'Expense').id
  const payload = { amount: 10, type: 'Expense', categoryId, comment: 'Device edit order' }
  const movement = await (
    await page.request.post('/api/transactions', { headers, data: payload })
  ).json()
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/transactions')
  await page.getByRole('button', { name: 'Edit Device edit order', exact: true }).click()
  await context.setOffline(true)
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Amount', { exact: true }).fill('20')
  await dialog.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  const newer = await page.request.put(`/api/transactions/${movement.id}`, {
    headers,
    data: {
      ...payload,
      amount: 30,
      mutationId: `pc-${info.project.name}`,
      editedAt: new Date(Date.now() + 2000).toISOString()
    }
  })
  expect(newer.status()).toBe(200)
  await context.setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  const conflict = page.getByRole('dialog', { name: 'Pending Changes' })
  await expect(conflict).toContainText('A newer edit exists on the server.')
  await conflict.getByRole('button', { name: 'Discard', exact: true }).click()
  await page
    .getByRole('dialog', { name: 'Discard pending change?' })
    .getByRole('button', { name: 'Discard', exact: true })
    .click()
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(localStorage.getItem('porkex_outbox') || '[]').length)
    )
    .toBe(0)
  const rows = await (await page.request.get('/api/transactions', { headers })).json()
  expect(rows.items[0].amount).toBe(30)
})

test('real analytics totals, net results and averages reach the income and expense chart', async ({
  page
}, info) => {
  await page.clock.install({ time: new Date('2024-03-06T17:00:00-05:00') })
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Analytics owner',
      email: `analytics-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}`, 'X-Porkex-Time-Zone': 'America/Lima' }
  expect(
    (
      await page.request.put(`/api/accounts/main-${user.id}`, {
        headers,
        data: { openingBalance: 1000, mutationId: randomUUID(), editedAt: new Date().toISOString() }
      })
    ).status()
  ).toBe(200)
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const funding = await page.request.put(`/api/accounts/main-${user.id}`, {
    headers,
    data: { openingBalance: 2000, mutationId: randomUUID(), editedAt: new Date().toISOString() }
  })
  expect(funding.status()).toBe(200)
  for (const [date, type, amount] of [
    ['2023-12-01', 'Expense', 999],
    ['2024-01-01', 'Income', 100.1],
    ['2024-01-02', 'Income', 0.2],
    ['2024-01-01', 'Expense', 40.1],
    ['2024-01-02', 'Expense', 0.2],
    ['2024-02-01', 'Expense', 90.99],
    ['2024-03-01', 'Income', 200.05]
  ] as const) {
    const category = categories.find((item: { type: string }) => item.type === type)
    const response = await page.request.post('/api/transactions', {
      headers,
      data: { date, type, amount, categoryId: category.id }
    })
    expect(response.status()).toBe(201)
  }
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )

  await page.goto('/analytics?months=3&days=7')
  // The PWA computes this chart locally. Compare it with the same API window.
  const analyticsResponse = await page.request.get(
    '/api/analytics?months=3&days=7&today=2024-03-06',
    { headers }
  )
  expect(analyticsResponse.status()).toBe(200)
  const data = await analyticsResponse.json()
  expect(data.range).toEqual({ months: 3, days: 7 })
  expect(data.monthlyData).toEqual([
    {
      month: 'Jan 24',
      monthStart: '2024-01-01',
      income: 100.3,
      expense: 40.3,
      net: 60,
      avgExpense: 40.3
    },
    {
      month: 'Feb 24',
      monthStart: '2024-02-01',
      income: 0,
      expense: 90.99,
      net: -90.99,
      avgExpense: 65.65
    },
    {
      month: 'Mar 24',
      monthStart: '2024-03-01',
      income: 200.05,
      expense: 0,
      net: 200.05,
      avgExpense: 43.76
    }
  ])
  expect(data.insights.currentMonthIncome).toBe(200.05)
  expect(data.insights.currentMonthExpense).toBe(0)
  await expectIncomeExpenseChart(page)

  const nextResponse = await page.request.get('/api/analytics?months=6&days=7&today=2024-03-06', {
    headers
  })
  await page.context().setOffline(true)
  await page.getByLabel('Months', { exact: true }).fill('6')
  await page.getByLabel('Months', { exact: true }).press('Enter')
  const expanded = await nextResponse.json()
  expect(expanded.monthlyData).toHaveLength(6)
  expect(expanded.monthlyData.slice(0, 3)).toEqual([
    { month: 'Oct 23', monthStart: '2023-10-01', income: 0, expense: 0, net: 0, avgExpense: 0 },
    { month: 'Nov 23', monthStart: '2023-11-01', income: 0, expense: 0, net: 0, avgExpense: 0 },
    {
      month: 'Dec 23',
      monthStart: '2023-12-01',
      income: 0,
      expense: 999,
      net: -999,
      avgExpense: 333
    }
  ])
  await expect(page).toHaveURL(/months=6/)
  await expect(
    page.getByRole('img', { name: 'Income vs expenses for the last 6 months', exact: true })
  ).toBeVisible()
})

test('enabled registration exposes Sign Up and creates an account through the real API', async ({
  page
}, info) => {
  await page.goto('/login')
  await page.getByRole('tab', { name: 'Sign Up', exact: true }).click()
  const email = `new-${info.project.name}@example.test`
  await page.getByLabel('Full Name', { exact: true }).fill('New Owner')
  await page.getByLabel('Email', { exact: true }).fill(email)
  await page.getByLabel('Password (min 6 chars)', { exact: true }).fill('secret123')
  await page.getByRole('button', { name: 'Create Account', exact: true }).click()
  await expect(page).toHaveURL('/')
  const token = await page.evaluate(() => localStorage.getItem('porkex_token'))
  const response = await page.request.get('/api/profile', {
    headers: { Authorization: `Bearer ${token}` }
  })
  expect(response.status()).toBe(200)
  expect((await response.json()).email).toBe(email)
})
test('real API and temporary SQLite confirm a replay exactly once', async ({
  page,
  context
}, info) => {
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token!)
      localStorage.setItem('porkex_user', user!)
    },
    { token: process.env.PORKEX_TEST_TOKEN, user: process.env.PORKEX_TEST_USER }
  )
  await page.goto('/transactions')
  await expect(page.getByRole('heading', { name: 'Transactions', exact: true })).toBeVisible()
  await context.setOffline(true)
  await quickAction(page, 'Expense')
  const dialog = page.getByRole('dialog')
  const description = `SQLite ${info.project.name}`
  await dialog.getByLabel('Amount', { exact: true }).fill('18.76')
  await dialog.getByLabel('Comment (optional)', { exact: true }).fill(description)
  await dialog.locator('.v-select').filter({ hasText: 'Category' }).click()
  await page.getByRole('option', { name: 'Food', exact: true }).click()
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(
    page.getByText('Change saved on this device; waiting to sync.', { exact: true })
  ).toHaveCount(0)
  await context.setOffline(false)
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(page.getByText(description, { exact: true })).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(() => JSON.parse(localStorage.getItem('porkex_outbox') || '[]').length)
    )
    .toBe(0)
  const response = await page.request.get(
    '/api/transactions?search=' + encodeURIComponent(description),
    {
      headers: {
        Authorization: `Bearer ${process.env.PORKEX_TEST_TOKEN}`,
        'X-Porkex-Time-Zone': 'America/Lima'
      }
    }
  )
  const data = await response.json()
  expect(data.total).toBe(1)
  expect(data.items[0].amount).toBe(18.76)
})

test('real API integrates tags, optional comments, undo, next-only edits and comparison charts', async ({
  page
}, info) => {
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token!)
      localStorage.setItem('porkex_user', user!)
    },
    { token: process.env.PORKEX_TEST_TOKEN, user: process.env.PORKEX_TEST_USER }
  )
  const headers = {
    Authorization: `Bearer ${process.env.PORKEX_TEST_TOKEN}`,
    'X-Porkex-Time-Zone': 'America/Lima'
  }
  const tagName = `Real ${info.project.name}`
  await page.goto('/transactions')
  await quickAction(page, 'Expense')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Amount', { exact: true }).fill('29.18')
  await dialog.locator('.v-select').filter({ hasText: 'Category' }).click()
  await page.getByRole('option', { name: 'Food', exact: true }).click()
  await dialog.getByRole('button', { name: 'Edit tags', exact: true }).click()
  const manager = page.getByRole('dialog', { name: 'Edit tags', exact: true })
  await manager.getByLabel('New tag name', { exact: true }).fill(tagName)
  await manager.getByLabel('New tag name', { exact: true }).press('Enter')
  await expect(manager.getByLabel(`Tag name ${tagName}`, { exact: true })).toBeVisible()
  await manager.getByRole('button', { name: 'Close dialog', exact: true }).click()
  await dialog.getByRole('button', { name: tagName, exact: true }).click()
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  const row = page.locator('.hover-row').filter({ has: page.getByText(tagName, { exact: true }) })
  await expect(row).toBeVisible()
  if (!(await row.getByText(tagName, { exact: true }).isVisible())) {
    await row.getByRole('button', { name: 'Show 1 tags', exact: true }).click()
    await expect(
      page.getByRole('listitem').filter({ hasText: new RegExp(`^${tagName}$`) })
    ).toBeVisible()
    await page.keyboard.press('Escape')
  } else await expect(page.getByText(tagName, { exact: true }).first()).toBeVisible()
  const movements = await (await page.request.get('/api/transactions', { headers })).json()
  const movement = movements.items.find((row: { tags?: { name: string }[] }) =>
    row.tags?.some(tag => tag.name === tagName)
  )
  expect(movement.comment).toBe('')
  expect(movement.amount).toBe(29.18)
  await row.getByRole('button', { name: 'Movement shortcuts', exact: true }).click()
  await page.getByText('Delete', { exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete', exact: true }).click()
  await page.getByRole('button', { name: 'Undo', exact: true }).click()
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('porkex_scheduled_deletes') || '[]').length
      )
    )
    .toBe(0)
  await expect(row).toBeVisible()
  expect(
    (await (await page.request.get('/api/transactions', { headers })).json()).items.some(
      (item: { id: number }) => item.id === movement.id
    )
  ).toBe(true)
  const ruleName = `Once ${info.project.name}`
  const response = await page.request.post('/api/recurring', {
    headers,
    data: {
      type: 'Expense',
      amount: 10,
      description: ruleName,
      categoryId: movement.categoryId,
      frequency: 'DAY',
      interval: 1,
      startDate: '2090-01-01'
    }
  })
  expect(response.status()).toBe(201)
  const rule = await response.json()
  await page.goto('/recurring')
  const card = page.locator('.v-card').filter({ has: page.getByText(ruleName, { exact: true }) })
  await card.getByRole('button', { name: `Pause ${ruleName}`, exact: true }).click()
  const pauseDialog = page.getByRole('dialog', { name: 'Pause rule?', exact: true })
  await pauseDialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  expect(
    (await (await page.request.get('/api/recurring', { headers })).json()).find(
      (item: { id: number }) => item.id === rule.id
    ).active
  ).toBe(true)
  for (const [action, active] of [
    ['Pause', false],
    ['Resume', true]
  ] as const) {
    await card.getByRole('button', { name: `${action} ${ruleName}`, exact: true }).click()
    const confirmation = page.getByRole('dialog', { name: `${action} rule?`, exact: true })
    await confirmation.getByRole('button', { name: action, exact: true }).click()
    await expect(confirmation).not.toBeVisible()
    await expect
      .poll(
        async () =>
          (await (await page.request.get('/api/recurring', { headers })).json()).find(
            (item: { id: number }) => item.id === rule.id
          ).active
      )
      .toBe(active)
  }
  await card.getByRole('button', { name: 'Edit next', exact: true }).click()
  const nextDialog = page.getByRole('dialog')
  await nextDialog.getByLabel('Amount', { exact: true }).fill('77.66')
  await nextDialog.getByLabel('Comment (optional)', { exact: true }).fill('')
  await nextDialog.getByRole('button', { name: tagName, exact: true }).click()
  await nextDialog.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(nextDialog).not.toBeVisible()
  await expect(card.getByText('Next only:', { exact: false })).toBeVisible()
  const rules = await (await page.request.get('/api/recurring', { headers })).json()
  const saved = rules.find((item: { id: number }) => item.id === rule.id)
  expect(saved.amount).toBe(10)
  expect(saved.nextException.amount).toBe(77.66)
  expect(saved.nextException.tags[0].name).toBe(tagName)
  await card.getByRole('button', { name: 'Skip next', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Skip', exact: true }).click()
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/recurring', { headers })).json()).find(
          (item: { id: number }) => item.id === rule.id
        ).nextDate
    )
    .toBe('2090-01-02T00:00:00.000Z')
  await page.goto('/analytics')
  const comparison = page.getByRole('region', { name: 'Category Comparison', exact: true })
  await comparison.locator('.comparison-selector').filter({ hasText: 'Period' }).click()
  await page.getByRole('option', { name: 'By Year', exact: true }).click()
  await expect(
    comparison.getByRole('columnheader', { name: 'This Year', exact: true })
  ).toBeVisible()
  await expect(comparison.getByText('Food', { exact: true })).toBeVisible()
  await expect(page.getByText('Period comparison', { exact: true })).toHaveCount(0)
})

test('accounts, savings, favorites, tag filters and balance privacy work together', async ({
  page,
  context
}, info) => {
  test.setTimeout(90_000)
  const registered = await page.request.post('/auth/register', {
    data: {
      name: 'Feature owner',
      email: `features-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  expect(registered.status()).toBe(201)
  const { token, user } = await registered.json()
  const headers = { Authorization: `Bearer ${token}` }
  expect(
    (
      await page.request.put(`/api/accounts/main-${user.id}`, {
        headers,
        data: { openingBalance: 500, mutationId: randomUUID(), editedAt: new Date().toISOString() }
      })
    ).status()
  ).toBe(200)
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/accounts')
  await page.getByRole('button', { name: 'New account', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: 'New account', exact: true })
  await dialog.getByLabel('Name', { exact: true }).fill('Cash')
  await dialog.getByLabel('Opening balance', { exact: true }).fill('50')
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  const initialHistory = await (
    await page.request.get('/api/accounts/movements', { headers })
  ).json()
  expect(initialHistory.items[0]).toMatchObject({
    kind: 'opening-balance',
    accountName: 'Cash',
    balance: 50
  })
  for (const balance of ['55', '50']) {
    await page
      .getByRole('button', { name: 'Edit balance adjustment for Cash', exact: true })
      .click()
    const adjustment = page.getByRole('dialog', { name: 'Edit balance adjustment', exact: true })
    await adjustment.getByLabel('Adjusted balance', { exact: true }).fill(balance)
    await adjustment.getByRole('button', { name: 'Update', exact: true }).click()
    await expect(adjustment).not.toBeVisible()
  }
  await quickAction(page, 'Transfer')
  dialog = page.getByRole('dialog', { name: 'New transfer', exact: true })
  await dialog.locator('.v-select').filter({ hasText: 'From account' }).click()
  await page
    .getByRole('listbox', { name: 'From account', exact: true })
    .getByRole('option', { name: 'Main', exact: true })
    .click()
  await dialog.locator('.v-select').filter({ hasText: 'To account' }).click()
  await page
    .getByRole('listbox', { name: 'To account', exact: true })
    .getByRole('option', { name: 'Cash', exact: true })
    .click()
  await dialog.getByLabel('Amount', { exact: true }).fill('20')
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.goto('/goals')
  await page.getByRole('button', { name: 'New Goal', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'New goal', exact: true })
  await dialog.getByLabel('Name', { exact: true }).click()
  await dialog.getByLabel('Name', { exact: true }).fill('Vacation')
  await dialog.getByLabel('Target amount', { exact: true }).fill('800')
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.getByRole('button', { name: 'Add funds', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'New transfer', exact: true })
  await dialog.locator('.v-select').filter({ hasText: 'From account' }).click()
  await page
    .getByRole('listbox', { name: 'From account', exact: true })
    .getByRole('option', { name: 'Main', exact: true })
    .click()
  await dialog.getByLabel('Amount', { exact: true }).fill('30')
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  const accounts = await (await page.request.get('/api/accounts', { headers })).json()
  const cash = accounts.find((a: { name: string }) => a.name === 'Cash')
  await page.goto('/')
  await page.locator('.balance-select').click()
  await page.getByRole('option', { name: 'Cash', exact: true }).click()
  await expect(page).toHaveURL('/')
  await expect
    .poll(() =>
      page.evaluate(id => localStorage.getItem(`porkex_dashboard_account_${id}`), user.id)
    )
    .toBe(cash.id)
  await expect(page.locator('h1')).toHaveText('$70.00')
  await page.getByRole('button', { name: 'Hide balances', exact: true }).click()
  await expect(page.getByText('****', { exact: true })).toHaveCount(5)
  await page.reload()
  await expect(page.getByText('****', { exact: true })).toHaveCount(5)
  await page.getByRole('button', { name: 'Show balances', exact: true }).click()
  await expect(page.locator('h1')).toHaveText('$70.00')
  await expect(page.getByText('Savings goals', { exact: true })).toHaveCount(0)
  await expect(page.getByText('Budget Summary', { exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('dashboard.png'), fullPage: true })
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const food = categories.find((c: { name: string }) => c.name === 'Food')
  const tagId = `feature-${info.project.name}`
  await page.request.post('/api/tags', { headers, data: { id: tagId, name: 'Lunch' } })
  await page.request.post('/api/transactions', {
    headers,
    data: {
      clientId: crypto.randomUUID(),
      type: 'Expense',
      amount: 12,
      categoryId: food.id,
      accountId: `main-${user.id}`,
      tagIds: [tagId],
      comment: 'Feature lunch'
    }
  })
  await page.goto('/transactions?period=year')
  await expect(page.getByText('Feature lunch', { exact: true })).toBeVisible()
  const pill = page.locator('.tag-pill').filter({ hasText: 'Lunch' }).first()
  if (await pill.isVisible()) await pill.click()
  else {
    await page.getByRole('button', { name: 'Show 1 tags', exact: true }).click()
    await page.getByText('Lunch', { exact: true }).filter({ visible: true }).click()
  }
  await expect(page).toHaveURL(/tag=lunch/)
  await expect(page.locator('.tag-pill[aria-pressed="true"]')).toHaveCount(1)
  await page.getByRole('button', { name: 'Movement shortcuts', exact: true }).first().click()
  await page.getByText('Duplicate', { exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'New Expense', exact: true })
  await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('12')
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByText('Feature lunch', { exact: true })).toHaveCount(2)
  await page.getByRole('button', { name: 'Movement shortcuts', exact: true }).first().click()
  await page.getByText('Favorite', { exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'New favorite', exact: true })
  await dialog.getByLabel('Favorite name', { exact: true }).fill('Usual lunch')
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await quickAction(page, 'Favorites')
  const favoriteButton = page.getByRole('button', { name: 'Usual lunch', exact: true })
  await expect(favoriteButton).toHaveClass(/rounded-xl/)
  expect(
    await favoriteButton.evaluate(node => {
      const card = node.closest('.favorite-card')!
      return (
        getComputedStyle(node).borderTopLeftRadius === getComputedStyle(card).borderTopLeftRadius
      )
    })
  ).toBe(true)
  await page.getByRole('button', { name: 'Usual lunch', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'New Expense', exact: true })
  await expect(dialog.getByLabel('Amount', { exact: true })).toHaveValue('12')
  expect((await (await page.request.get('/api/transactions', { headers })).json()).total).toBe(2)
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click()
  await page
    .getByRole('dialog', { name: 'Favorites', exact: true })
    .getByRole('button', { name: 'Close dialog', exact: true })
    .click()
  await context.setOffline(true)
  await quickAction(page, 'Expense')
  dialog = page.getByRole('dialog', { name: 'New Expense', exact: true })
  await dialog.getByLabel('Amount', { exact: true }).fill('2')
  await dialog.locator('.v-select').filter({ hasText: 'Category' }).click()
  await page.getByRole('option', { name: 'Food', exact: true }).click()
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.getByRole('button', { name: 'Pending Changes', exact: true }).click()
  const center = page.getByRole('dialog', { name: 'Pending Changes', exact: true })
  await expect(center.getByRole('button', { name: 'Edit', exact: true })).toBeEnabled()
  await center.getByRole('button', { name: 'Discard', exact: true }).click()
  const confirmation = page.getByRole('dialog', { name: 'Discard pending change?', exact: true })
  await confirmation.getByRole('button', { name: 'Discard', exact: true }).click()
  await expect(center.getByText('No pending changes.', { exact: true })).toBeVisible()
  await context.setOffline(false)
})

test('category handles persist order across pickers and offline recovery, with colored reassignment', async ({
  page,
  context
}, info) => {
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Category owner',
      email: `category-order-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}` }
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const expenses = categories.filter((category: { type: string }) => category.type === 'Expense')
  expect(expenses.length).toBeGreaterThan(2)
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/categories')
  const cards = page.locator('[data-category-id]')
  await expect(cards).toHaveCount(expenses.length)
  await expect(cards.first()).not.toContainText('Total')
  const first = expenses[0]
  const second = expenses[1]
  await page
    .getByRole('button', { name: `Reorder ${first.name}; arrow keys move it`, exact: true })
    .press('ArrowDown')
  await expect
    .poll(async () =>
      (await (await page.request.get('/api/categories', { headers })).json())
        .filter((category: { type: string }) => category.type === 'Expense')
        .map((category: { id: number }) => category.id)
    )
    .toEqual([
      second.id,
      first.id,
      ...expenses.slice(2).map((category: { id: number }) => category.id)
    ])
  await page.reload()
  await expect(cards.first()).toHaveAttribute('data-category-id', String(second.id))
  const handle = page.getByRole('button', {
    name: `Reorder ${second.name}; arrow keys move it`,
    exact: true
  })
  const from = await handle.boundingBox()
  const to = await cards.nth(1).boundingBox()
  expect(from).not.toBeNull()
  expect(to).not.toBeNull()
  if (info.project.name === 'android') {
    const touch = await context.newCDPSession(page)
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints: [{ x: from!.x + from!.width / 2, y: from!.y + from!.height / 2, id: 1 }]
    })
    await page.waitForTimeout(300)
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: to!.x + to!.width / 2, y: to!.y + to!.height / 2, id: 1 }]
    })
    await touch.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x: page.viewportSize()!.width - 8, y: 82, id: 1 }]
    })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await touch.detach()
  } else {
    await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2)
    await page.mouse.down()
    await page.waitForTimeout(300)
    await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 8 })
    await page.mouse.move(page.viewportSize()!.width - 8, 82)
    await page.mouse.up()
  }
  await expect(cards.first()).toHaveAttribute('data-category-id', String(first.id))
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/categories', { headers })).json()).filter(
          (category: { type: string }) => category.type === 'Expense'
        )[0].id
    )
    .toBe(first.id)
  await expect(
    page.getByRole('button', { name: `Reorder ${first.name}; arrow keys move it`, exact: true })
  ).toBeEnabled()
  await context.setOffline(true)
  await page
    .getByRole('button', { name: `Reorder ${first.name}; arrow keys move it`, exact: true })
    .press('ArrowDown')
  await expect(cards.first()).toHaveAttribute('data-category-id', String(second.id))
  await page.getByRole('button', { name: 'New Category', exact: true }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Close dialog', exact: true }).click()
  await context.setOffline(false)
  await expect
    .poll(
      async () =>
        (await (await page.request.get('/api/categories', { headers })).json()).filter(
          (category: { type: string }) => category.type === 'Expense'
        )[0].id
    )
    .toBe(second.id)
  await page.goto('/transactions')
  const select = page
    .locator('.transaction-filters .v-select')
    .filter({ has: page.getByLabel('Category', { exact: true }) })
  await select.click()
  await expect(page.getByRole('option').first()).toContainText(second.name)
  await page.keyboard.press('Escape')
  expect(
    (
      await page.request.put(`/api/accounts/main-${user.id}`, {
        headers,
        data: { openingBalance: 10, mutationId: randomUUID(), editedAt: new Date().toISOString() }
      })
    ).status()
  ).toBe(200)
  expect(
    (
      await page.request.post('/api/transactions', {
        headers,
        data: {
          clientId: randomUUID(),
          accountId: `main-${user.id}`,
          categoryId: first.id,
          type: 'Expense',
          amount: 1,
          date: '2026-01-01',
          comment: ''
        }
      })
    ).status()
  ).toBe(201)
  const refreshedCategories = page.waitForResponse(
    response =>
      response.url().includes('/api/categories') &&
      response.request().method() === 'GET' &&
      response.ok()
  )
  await page.goto('/categories')
  await refreshedCategories
  await page.getByRole('button', { name: `Delete ${first.name}`, exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.locator('.v-select').filter({ hasText: 'Move transactions to' }).click()
  const option = page.getByRole('option').filter({ hasText: second.name })
  expect(
    await option.locator('.category-dot').evaluate(
      (element, color) =>
        (element as HTMLElement).style.backgroundColor ===
        (() => {
          const probe = document.createElement('span')
          probe.style.backgroundColor = String(color)
          return probe.style.backgroundColor
        })(),
      second.color
    )
  ).toBe(true)
  await option.click()
  expect(
    await dialog.locator('.v-select .category-dot').evaluate(
      (element, color) =>
        (element as HTMLElement).style.backgroundColor ===
        (() => {
          const probe = document.createElement('span')
          probe.style.backgroundColor = String(color)
          return probe.style.backgroundColor
        })(),
      second.color
    )
  ).toBe(true)
  await page.screenshot({ path: info.outputPath('category-reassignment.png'), fullPage: true })
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  const budgetCash = randomUUID()
  expect(
    (
      await page.request.post('/api/accounts', {
        headers,
        data: { id: budgetCash, name: 'AAA Cash', openingBalance: 0 }
      })
    ).status()
  ).toBe(201)
  for (const [categoryId, accountId] of [
    [first.id, budgetCash],
    [first.id, `main-${user.id}`],
    [second.id, `main-${user.id}`]
  ]) {
    expect(
      (
        await page.request.post('/api/budgets', {
          headers,
          data: { clientId: randomUUID(), categoryId, accountId, amount: 100, period: 'MONTH' }
        })
      ).status()
    ).toBe(201)
  }
  await page.goto('/budgets?period=MONTH')
  await expect
    .poll(() =>
      page
        .getByRole('button', { name: /^Edit budget for / })
        .evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')))
    )
    .toEqual([
      `Edit budget for ${second.name}`,
      `Edit budget for ${first.name}`,
      `Edit budget for ${first.name}`
    ])
  await expect(
    page
      .locator('.app-entity-header')
      .filter({ has: page.getByText(first.name, { exact: true }) })
      .locator('.app-entity-header__heading .text-caption')
  ).toHaveText([/Main/, /AAA Cash/])
  await page.goto('/')
  await page
    .getByRole('group', { name: 'Dashboard period', exact: true })
    .getByRole('button', { name: 'Month', exact: true })
    .click()
  const summary = page
    .locator('.v-card')
    .filter({ has: page.getByText('Budget Summary', { exact: true }) })
  await expect(summary.locator('.budget-summary-label')).toHaveText([
    new RegExp(second.name + '.*Main', 's'),
    new RegExp(first.name + '.*Main', 's'),
    new RegExp(first.name + '.*AAA Cash', 's')
  ])
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
})

test('yearly budgets can be created and dashboard cycles follow Day Week Month Year', async ({
  page
}, info) => {
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Yearly owner',
      email: `yearly-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}` }
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const category = categories.find((item: { type: string }) => item.type === 'Expense')
  for (const [period, amount] of [
    ['DAY', 25],
    ['WEEK', 100],
    ['MONTH', 200]
  ])
    expect(
      (
        await page.request.post('/api/budgets', {
          headers,
          data: {
            clientId: randomUUID(),
            accountId: `main-${user.id}`,
            categoryId: category.id,
            amount,
            period
          }
        })
      ).status()
    ).toBe(201)
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/budgets')
  const period = page.getByRole('group', { name: 'Budget period', exact: true })
  await expect(period.getByRole('button')).toHaveText([
    'Today',
    'This week',
    'This month',
    'This year'
  ])
  await expect(period.getByRole('button', { name: 'This week', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true'
  )
  await period.getByRole('button', { name: 'This year', exact: true }).click()
  await page.getByRole('button', { name: 'New Budget', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'New Budget', exact: true })
  await expect(dialog.locator('.v-select').filter({ hasText: 'Repeats' })).toContainText(
    'Every year'
  )
  await dialog.locator('.v-select').filter({ hasText: 'Category' }).click()
  await page.getByRole('option', { name: category.name, exact: true }).click()
  await dialog.getByLabel('Budget amount', { exact: true }).fill('300')
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByText('Main · Yearly', { exact: false })).toBeVisible()
  await page.goto('/')
  const summary = page
    .locator('.v-card')
    .filter({ has: page.getByText('Budget Summary', { exact: true }) })
  for (const [label, cycle, amount] of [
    ['Day', 'Daily', '$25.00'],
    ['Week', 'Weekly', '$100.00'],
    ['Month', 'Monthly', '$200.00'],
    ['Year', 'Yearly', '$300.00']
  ]) {
    await page
      .getByRole('group', { name: 'Dashboard period', exact: true })
      .getByRole('button', { name: label, exact: true })
      .click()
    await expect(summary).toContainText(cycle)
    await expect(summary).toContainText(amount)
  }
  await page.screenshot({ path: info.outputPath('yearly-budget-summary.png'), fullPage: true })
})

test('goal create and removal errors stay inside their modal and clear between actions', async ({
  page
}, info) => {
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'Goal owner',
      email: `goal-errors-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}` }
  const id = `goal-errors-${user.id}`
  expect(
    (
      await page.request.post('/api/goals', {
        headers,
        data: { id, name: 'Vacation', targetAmount: 100 }
      })
    ).status()
  ).toBe(201)
  expect(
    (
      await page.request.put(`/api/accounts/main-${user.id}`, {
        headers,
        data: { openingBalance: 50, editedAt: new Date().toISOString(), mutationId: randomUUID() }
      })
    ).status()
  ).toBe(200)
  expect(
    (
      await page.request.post('/api/transfers', {
        headers,
        data: {
          id: randomUUID(),
          sourceId: `main-${user.id}`,
          destinationId: id,
          amount: 20,
          date: new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' }),
          comment: ''
        }
      })
    ).status()
  ).toBe(201)
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  page.on('dialog', dialog => dialog.accept())
  await page.goto('/goals')
  await page.getByRole('button', { name: 'New Goal', exact: true }).click()
  let dialog = page.getByRole('dialog', { name: 'New goal', exact: true })
  await dialog.getByLabel('Name', { exact: true }).click()
  await dialog.getByLabel('Name', { exact: true }).fill('Vacation')
  await dialog.getByLabel('Target amount', { exact: true }).fill('200')
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog.getByRole('alert')).toContainText('An account with that name already exists.')
  await expect(
    page.getByRole('alert').filter({ hasText: 'An account with that name already exists.' })
  ).toHaveCount(1)
  await dialog.getByRole('button', { name: 'Close dialog', exact: true }).click()
  await expect(
    page.getByRole('alert').filter({ hasText: 'An account with that name already exists.' })
  ).toHaveCount(0)
  await page.getByRole('button', { name: 'Remove Vacation', exact: true }).click()
  dialog = page.getByRole('dialog', { name: 'Remove goal?', exact: true })
  await dialog.getByRole('button', { name: 'Remove', exact: true }).click()
  await expect(dialog.getByRole('alert')).toBeVisible()
  await expect(page.getByRole('alert')).toHaveCount(1)
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'New Goal', exact: true }).click()
  await expect(page.getByRole('dialog').getByRole('alert')).toHaveCount(0)
})

test('readable account tag and category URLs resolve internal IDs and accept legacy links', async ({
  page
}, info) => {
  const registration = await page.request.post('/auth/register', {
    data: {
      name: 'URL owner',
      email: `readable-url-${info.project.name}@example.test`,
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { token, user } = await registration.json()
  const headers = { Authorization: `Bearer ${token}` }
  const cash = randomUUID(),
    tag = randomUUID()
  expect(
    (
      await page.request.post('/api/accounts', {
        headers,
        data: { id: cash, name: 'Daily Cash', openingBalance: 100 }
      })
    ).status()
  ).toBe(201)
  expect(
    (
      await page.request.post('/api/tags', { headers, data: { id: tag, name: 'Home Daily' } })
    ).status()
  ).toBe(201)
  const categories = await (await page.request.get('/api/categories', { headers })).json()
  const food = categories.find((category: { name: string }) => category.name === 'Food')
  expect(
    (
      await page.request.post('/api/transactions', {
        headers,
        data: {
          clientId: randomUUID(),
          accountId: cash,
          categoryId: food.id,
          tagIds: [tag],
          type: 'Expense',
          amount: 2,
          comment: 'Readable URL lunch',
          date: new Date().toLocaleDateString('en-CA', { timeZone: 'America/Lima' })
        }
      })
    ).status()
  ).toBe(201)
  await page.addInitScript(
    ({ token, user }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { token, user }
  )
  await page.goto('/transactions?period=year&account=daily-cash&tag=home-daily&category=food')
  await expect(page.getByText('Readable URL lunch', { exact: true })).toBeVisible()
  for (const path of ['/analytics', '/budgets', '/recurring']) {
    await page.goto(path + '?account=daily-cash')
    await expect(page.locator('.account-filter')).toContainText('Daily Cash')
    expect(new URL(page.url()).searchParams.get('account')).toBe('daily-cash')
  }
  await page.goto(`/transactions?period=year&accountId=${cash}&tagId=${tag}&category=${food.id}`)
  await expect(page.getByText('Readable URL lunch', { exact: true })).toBeVisible()
  await expect.poll(() => new URL(page.url()).searchParams.get('account')).toBe('daily-cash')
  const query = new URL(page.url()).searchParams
  expect(query.get('tag')).toBe('home-daily')
  expect(query.get('category')).toBe('food')
  expect(query.has('accountId') || query.has('tagId')).toBe(false)
  await page.reload()
  await expect(page.getByText('Readable URL lunch', { exact: true })).toBeVisible()
})
test('closed PWA uploads queued work and downloads remote changes before reopening offline', async ({
  page,
  context,
  request
}, info) => {
  test.setTimeout(100000)
  const registration = await request.post('/auth/register', {
    data: {
      name: 'Background owner',
      email: 'closed-' + info.project.name + randomUUID() + '@example.test',
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { token, user } = await registration.json()
  const headers = { Authorization: 'Bearer ' + token, 'X-Porkex-Time-Zone': 'America/Lima' }
  const base = '/api/accounts/main-' + user.id
  expect(
    (
      await request.put(base, {
        headers,
        data: { openingBalance: 100, mutationId: randomUUID(), editedAt: new Date().toISOString() }
      })
    ).ok()
  ).toBe(true)
  const categories = await (await request.get('/api/categories', { headers })).json()
  const income = categories.find((row: { type: string }) => row.type === 'Income')
  await page.addInitScript(
    ({ user, token }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { user, token }
  )
  await page.goto('/')
  await page.getByRole('button', { name: 'Pending Changes', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('Offline data ready')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await page.route('**/api/**', route =>
    route.fulfill({ status: 503, json: { error: 'Unavailable' } })
  )
  await page.goto('/categories')
  await page.getByRole('button', { name: 'New Category', exact: true }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Name', { exact: true }).fill('Local books')
  await dialog.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await page.goto('/transactions')
  await quickAction(page, 'Expense')
  await dialog.getByLabel('Amount', { exact: true }).fill('12.34')
  await dialog.getByLabel('Comment (optional)').fill('Closed app purchase')
  await dialog.locator('.v-select').filter({ hasText: 'Category' }).click()
  await page.getByRole('option', { name: 'Local books', exact: true }).click()
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByText('Closed app purchase', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.porkex_outbox).length)).toBe(2)
  const rows = async () =>
    (await (await request.get('/api/transactions/local', { headers })).json()).items
  expect(await rows()).toHaveLength(0)
  await page.close()
  expect(context.pages()).toHaveLength(0)
  expect(
    (
      await request.post('/api/transactions', {
        headers,
        data: {
          clientId: randomUUID(),
          type: 'Income',
          categoryId: income.id,
          amount: 25,
          comment: 'Remote deposit'
        }
      })
    ).status()
  ).toBe(201)
  await expect.poll(rows, { timeout: 40000 }).toHaveLength(2)
  expect(await rows()).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        amount: 12.34,
        comment: 'Closed app purchase',
        category: expect.objectContaining({ name: 'Local books' })
      })
    ])
  )
  const worker = context.serviceWorkers()[0]!
  await expect
    .poll(
      () =>
        worker.evaluate(
          () =>
            new Promise<boolean>((resolve, reject) => {
              const open = indexedDB.open('porkex-sync')
              open.onerror = () => reject(open.error)
              open.onsuccess = () => {
                const db = open.result
                const read = db.transaction('work').objectStore('work').get('active')
                read.onsuccess = () => {
                  resolve(!!read.result?.completed && !read.result.token)
                  db.close()
                }
              }
            })
        ),
      { timeout: 20000 }
    )
    .toBe(true)
  await context.setOffline(true)
  const reopened = await context.newPage()
  await reopened.goto('/')
  await expect(reopened.locator('.dashboard-total')).toHaveText('$112.66')
  await expect(reopened.getByText('Closed app purchase', { exact: true })).toHaveCount(1)
  await expect(reopened.getByText('Remote deposit', { exact: true })).toHaveCount(1)
  expect(await reopened.evaluate(() => JSON.parse(localStorage.porkex_outbox).length)).toBe(0)
})
test('closed PWA preserves rejected expenses for correction and resumes the queue', async ({
  page,
  context,
  request
}, info) => {
  test.setTimeout(90000)
  const registration = await request.post('/auth/register', {
    data: {
      name: 'Conflict owner',
      email: 'conflict-' + info.project.name + randomUUID() + '@example.test',
      password: 'secret123'
    }
  })
  expect(registration.status()).toBe(201)
  const { token, user } = await registration.json()
  const headers = { Authorization: 'Bearer ' + token, 'X-Porkex-Time-Zone': 'America/Lima' }
  const funds = async (balance: number) =>
    expect(
      (
        await request.put('/api/accounts/main-' + user.id, {
          headers,
          data: { balance, mutationId: randomUUID(), editedAt: new Date().toISOString() }
        })
      ).ok()
    ).toBe(true)
  await funds(100)
  const categories = await (await request.get('/api/categories', { headers })).json()
  const category = categories.find((row: { type: string }) => row.type === 'Expense')
  await page.addInitScript(
    ({ user, token }) => {
      localStorage.setItem('porkex_token', token)
      localStorage.setItem('porkex_user', JSON.stringify(user))
    },
    { user, token }
  )
  await page.goto('/')
  await page.getByRole('button', { name: 'Pending Changes', exact: true }).click()
  await expect(page.getByRole('dialog')).toContainText('Offline data ready')
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => true))
  await page.route('**/api/**', route =>
    route.fulfill({ status: 503, json: { error: 'Unavailable' } })
  )
  await page.goto('/transactions')
  await funds(10)
  await quickAction(page, 'Expense')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Amount', { exact: true }).fill('20')
  await dialog.getByLabel('Comment (optional)').fill('Over budget')
  await dialog.locator('.v-select').filter({ hasText: 'Category' }).click()
  await page.getByRole('option', { name: category.name, exact: true }).click()
  await dialog.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(dialog).not.toBeVisible()
  await expect(page.getByText('Over budget', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => JSON.parse(localStorage.porkex_outbox).length)).toBe(1)
  await page.close()
  await expect
    .poll(
      () =>
        context.serviceWorkers()[0]!.evaluate(
          () =>
            new Promise<string>((resolve, reject) => {
              const open = indexedDB.open('porkex-sync')
              open.onerror = () => reject(open.error)
              open.onsuccess = () => {
                const db = open.result
                const read = db.transaction('work').objectStore('work').get('active')
                read.onsuccess = () => {
                  resolve(read.result?.completed ? read.result.queue[0]?.status : 'waiting')
                  db.close()
                }
              }
            })
        ),
      { timeout: 25000 }
    )
    .toBe('blocked')
  const reopened = await context.newPage()
  await reopened.goto('/')
  const center = reopened.getByRole('dialog', { name: 'Pending Changes', exact: true })
  await expect(center).toContainText('Sync conflict.')
  await center.getByRole('button', { name: 'Edit', exact: true }).click()
  const edit = reopened.getByRole('dialog', { name: 'Edit Transaction', exact: true })
  await edit.getByLabel('Amount', { exact: true }).fill('5')
  await edit.getByRole('button', { name: 'Update', exact: true }).click()
  await expect(center).toContainText('No pending changes.', { timeout: 20000 })
  const rows = await (await request.get('/api/transactions/local', { headers })).json()
  expect(rows.items).toMatchObject([{ amount: 5, comment: 'Over budget' }])
})
