<template>
  <AppPage>
    <AppPageHeader
      :title="translate('Accounts')"
      :subtitle="translate('Manage your accounts and balances.')"
      ><template #actions
        ><AppButton
          color="primary"
          :prepend-icon="mdiPlus"
          @click="
            () => {
              editing = null
              accountDialog = true
            }
          "
          >{{ translate('New account') }}</AppButton
        ></template
      ></AppPageHeader
    >
    <v-alert v-if="accountsError || transfersError" type="error" class="mb-4">{{
      translate(accountsError || transfersError)
    }}</v-alert>
    <AppPageSkeleton v-if="loading && !hasLoaded" page="accounts" :header="false" />
    <AppEntityGrid v-else>
      <div v-for="account in orderedAccounts" :key="account.id" :data-account-card="account.id">
        <AppCard
          ><AppCardBody>
            <AppEntityHeader
              :title="account.name"
              :icon="mdiWalletOutline"
              color="success"
              subtitle-class="text-warning"
              stack-actions
              :subtitle="
                account.pendingArchive === 'restore'
                  ? translate('Restoration pending')
                  : account.pendingArchive === 'archive'
                    ? translate('Archiving pending')
                    : account.archived
                      ? translate('Archived')
                      : undefined
              "
            >
              <template #title
                ><span class="font-weight-bold">{{ account.name }}</span></template
              >
              <template #actions>
                <AppDragHandle
                  v-if="!account.isMain"
                  :label="translate('Reorder {0}; arrow keys move it', { 0: account.name })"
                  :disabled="movableAccounts.length < 2"
                  @pointerdown="startDrag($event, account.id)"
                  @keydown.up.prevent="moveAccount(account.id, -1)"
                  @keydown.down.prevent="moveAccount(account.id, 1)"
                  @keydown.left.prevent="moveAccount(account.id, -1)"
                  @keydown.right.prevent="moveAccount(account.id, 1)"
                  @keydown.esc="cancelDrag" />
                <AppIconButton
                  v-if="!account.archived"
                  :icon="mdiPencilOutline"
                  :label="translate('Edit {0}', { 0: account.name })"
                  color="primary"
                  @click="
                    () => {
                      editing = account
                      accountDialog = true
                    }
                  " /><AppIconButton
                  v-if="!account.isMain && !account.archived"
                  :icon="mdiArchiveOutline"
                  :label="translate('Archive {0}', { 0: account.name })"
                  color="warning"
                  @click="archiving = account" /><AppIconButton
                  v-if="account.archived"
                  :icon="mdiRestore"
                  :label="translate('Restore {0}', { 0: account.name })"
                  color="warning"
                  @click="restoring = account" /><AppIconButton
                  v-if="account.archived"
                  :icon="mdiDeleteOutline"
                  :label="translate('Delete {0}', { 0: account.name })"
                  color="error"
                  @click="deletingAccount = account"
              /></template>
            </AppEntityHeader>
            <div class="d-flex flex-wrap align-baseline ga-2 mt-3">
              <p class="text-h6 mb-0 text-no-wrap">
                {{ cs }}{{ formatMoney(account.projectedBalance ?? account.balance) }}
              </p>
              <PendingBalance :account="account" :show-expected="false" class="ms-auto text-end" />
            </div> </AppCardBody
        ></AppCard>
      </div>
    </AppEntityGrid>
    <AppCard
      :title="translate('Account Movements')"
      title-class="font-weight-bold"
      class="mt-6 overflow-hidden account-movements"
    >
      <template #header-actions>
        <AppSelect
          v-model="accountFilter"
          :items="historyAccounts"
          :item-title="historyAccountTitle"
          item-value="id"
          :label="translate('Account')"
          clearable
          density="compact"
          hide-details
          class="history-account-filter"
        />
      </template>
      <AppCardBody padding="pa-0">
        <div
          v-if="historyLoading && !historyLoaded"
          role="status"
          :aria-label="translate('Loading account movements')"
        >
          <AppSkeleton type="rows" :rows="4" />
        </div>
        <AppEmptyState
          v-else-if="!visibleMovements.length"
          :icon="mdiSwapHorizontal"
          :title="translate('No account movements yet')"
          :description="
            translate('Transfers, opening balances and balance adjustments will appear here.')
          "
          padding="8"
        />
        <v-list
          v-if="visibleMovements.length"
          bg-color="transparent"
          class="py-0"
          :aria-label="translate('Account movements')"
        >
          <template v-for="(transfer, index) in visibleMovements" :key="transfer.id">
            <v-list-item class="px-6 py-2 transfer-history-row">
              <TransferSummary v-if="transfer.kind === 'transfer'" :transfer="transfer">
                <template #actions>
                  <AppIconButton
                    :icon="mdiPencilOutline"
                    :label="
                      translate('Edit transfer from {0} to {1}', {
                        0: transfer.source.name,
                        1: transfer.destination.name
                      })
                    "
                    :size="32"
                    color="primary"
                    @click="editTransfer(transfer)"
                  />
                  <AppIconButton
                    :icon="mdiDeleteOutline"
                    :label="
                      translate('Delete transfer from {0} to {1}', {
                        0: transfer.source.name,
                        1: transfer.destination.name
                      })
                    "
                    :size="32"
                    color="error"
                    @click="deleting = transfer"
                  />
                </template>
              </TransferSummary>
              <AccountHistoryRow
                v-else
                :date="transfer.date"
                :comment="
                  translate(
                    transfer.kind === 'opening-balance' ? 'Opening balance' : 'Balance adjustment'
                  )
                "
                :icon="mdiTuneVariant"
                color="warning"
              >
                <template #details
                  ><strong class="text-body-2 text-success">{{
                    transfer.accountName
                  }}</strong></template
                >
                <template #value>
                  <div class="text-warning text-body-2 font-weight-bold">
                    {{ cs }}{{ formatMoney(transfer.balance) }}
                  </div>
                  <div class="text-caption text-medium-emphasis">
                    {{ translate('from') }} {{ cs }}{{ formatMoney(transfer.previousBalance) }}
                  </div>
                </template>
                <template #actions>
                  <AppIconButton
                    :icon="mdiPencilOutline"
                    :label="
                      translate('Edit balance adjustment for {0}', { 0: transfer.accountName })
                    "
                    :size="32"
                    :color="
                      historyAccounts.some(account => account.id === transfer.accountId)
                        ? 'primary'
                        : 'on-surface-variant'
                    "
                    :disabled="!historyAccounts.some(account => account.id === transfer.accountId)"
                    @click="editAdjustment(transfer)"
                  />
                  <AppIconButton
                    :icon="mdiDeleteOutline"
                    :label="
                      translate('Delete balance adjustment for {0}', { 0: transfer.accountName })
                    "
                    :size="32"
                    color="error"
                    @click="deletingAdjustment = transfer"
                  />
                </template>
              </AccountHistoryRow>
            </v-list-item>
            <v-divider v-if="index < visibleMovements.length - 1" class="border-outline-variant" />
          </template>
        </v-list>
        <v-pagination
          v-if="history.totalPages > 1"
          v-model="page"
          :length="history.totalPages"
        /> </AppCardBody
    ></AppCard>
    <QuickActions @saved="refresh" />
    <AccountDialog v-model="accountDialog" :account="editing" @saved="refresh" />
    <BalanceAdjustmentDialog
      v-model="adjustmentDialog"
      :adjustment="editingAdjustment"
      @saved="refresh"
    />
    <AppConfirmDialog
      :model-value="!!deletingAdjustment"
      :title="translate('Delete balance adjustment?')"
      :error="error"
      :confirm-label="translate('Delete')"
      :loading="busy"
      @update:model-value="deletingAdjustment = null"
      @confirm="removeAdjustment"
      >{{
        translate(
          'The adjustment will be removed and its effect on the account balance will be reversed.'
        )
      }}</AppConfirmDialog
    >
    <TransferDialog v-model="transferDialog" :transfer="editingTransfer" @saved="refresh" />
    <AppConfirmDialog
      :model-value="!!deleting"
      :title="translate('Delete transfer?')"
      :error="error"
      :confirm-label="translate('Delete')"
      :loading="busy"
      @update:model-value="deleting = null"
      @confirm="remove"
      >{{
        translate(
          'Both account balances will be recalculated. The transfer will leave the history.'
        )
      }}</AppConfirmDialog
    >
    <AppConfirmDialog
      :model-value="!!archiving"
      :title="translate('Archive account?')"
      :error="error"
      :confirm-label="translate('Archive')"
      color="warning"
      :loading="busy"
      @update:model-value="archiving = null"
      @confirm="archive"
      >{{
        translate(
          'The account must have a zero balance and no active recurring rules. Its history will remain available.'
        )
      }}</AppConfirmDialog
    >
    <AppConfirmDialog
      :model-value="!!restoring"
      :title="translate('Restore account?')"
      :error="error"
      :confirm-label="translate('Restore')"
      color="warning"
      :loading="busy"
      @update:model-value="restoring = null"
      @confirm="restore"
      >{{
        translate('The account will be available for new transactions and transfers again.')
      }}</AppConfirmDialog
    >
    <AppConfirmDialog
      :model-value="!!deletingAccount"
      :title="translate('Delete account?')"
      :error="error"
      :confirm-label="translate('Delete')"
      :loading="busy"
      @update:model-value="deletingAccount = null"
      @confirm="removeAccount"
      >{{
        translate(
          'Permanently delete this archived account? Accounts with transactions, transfers, budgets or recurring rules cannot be deleted.'
        )
      }}</AppConfirmDialog
    >
  </AppPage>
</template>
<script setup lang="ts">
import { t as translate } from '@/i18n'
import AppPageSkeleton from '@/components/AppPageSkeleton.vue'
import AppSkeleton from '@/components/ui/AppSkeleton.vue'
import AppEntityGrid from '@/components/ui/AppEntityGrid.vue'
import AppEntityHeader from '@/components/ui/AppEntityHeader.vue'
import { computed, onMounted, ref, watch } from 'vue'
import { hiddenAccountMovementPaths, scheduleAccountMovementDelete } from '@/utils/undoDelete'
import {
  mdiSwapHorizontal,
  mdiWalletOutline,
  mdiPlus,
  mdiPencilOutline,
  mdiArchiveOutline,
  mdiRestore,
  mdiDeleteOutline,
  mdiTuneVariant
} from '@mdi/js'
import AppDragHandle from '@/components/ui/AppDragHandle.vue'
import { useReorderableList } from '@/composables/useReorderableList'
import { useSnackbar } from '@/composables/useSnackbar'
import { saveAccountOrder, useAccounts } from '@/composables/useAccounts'
import { useAsyncData } from '@/composables/useAsyncData'
import { api, fetchJson, isQueuedResponse } from '@/utils/api'
import { pendingActivity } from '@/composables/usePendingActivity'
import { parseMoneyInput } from '@/utils/moneyInput'
import { readLocalTransactionSnapshot } from '@/utils/localTransactions'
import { formatMoney, useCurrencySymbol } from '@/utils/currency'
import type { Account, Transfer, BalanceAdjustment } from '@/types'
import BalanceAdjustmentDialog from '@/components/BalanceAdjustmentDialog.vue'
import PendingBalance from '@/components/PendingBalance.vue'
import AccountDialog from '@/components/AccountDialog.vue'
import QuickActions from '@/components/QuickActions.vue'
import TransferDialog from '@/components/TransferDialog.vue'
import TransferSummary from '@/components/TransferSummary.vue'
import AccountHistoryRow from '@/components/AccountHistoryRow.vue'
import AppEmptyState from '@/components/ui/AppEmptyState.vue'
import AppPage from '@/components/ui/AppPage.vue'
import AppPageHeader from '@/components/ui/AppPageHeader.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppCardBody from '@/components/ui/AppCardBody.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppIconButton from '@/components/ui/AppIconButton.vue'
import AppSelect from '@/components/ui/AppSelect.vue'
import AppConfirmDialog from '@/components/ui/AppConfirmDialog.vue'
const { accounts, loading, hasLoaded, run, error: accountsError } = useAccounts(),
  cs = useCurrencySymbol()
const { showSnack } = useSnackbar()
const pinnedAccounts = computed(() => accounts.value.filter(account => account.isMain))
const {
  ordered: movableAccounts,
  startDrag,
  move,
  cancelDrag
} = useReorderableList({
  attribute: 'data-account-card',
  busy: () => false,
  source: () => accounts.value.filter(account => !account.isMain),
  async save(rows) {
    const ids = rows.map(row => row.id)
    try {
      saveAccountOrder(ids)
    } catch {
      showSnack('Could not save the account order on this device.', 'error')
    }
  }
})
const orderedAccounts = computed(() => [...pinnedAccounts.value, ...movableAccounts.value])
function moveAccount(id: string, offset: number) {
  const index = movableAccounts.value.findIndex(account => account.id === id)
  if (index >= 0) void move(index, offset)
}
const accountDialog = ref(false),
  adjustmentDialog = ref(false),
  editingAdjustment = ref<BalanceAdjustment | null>(null),
  deletingAdjustment = ref<BalanceAdjustment | null>(null),
  transferDialog = ref(false),
  editing = ref<Account | null>(null),
  editingTransfer = ref<Transfer | null>(null),
  deleting = ref<Transfer | null>(null),
  archiving = ref<Account | null>(null),
  restoring = ref<Account | null>(null),
  deletingAccount = ref<Account | null>(null),
  busy = ref(false),
  error = ref(''),
  accountFilter = ref<string | null>(null),
  page = ref(1)
watch([deletingAdjustment, deleting, archiving, restoring, deletingAccount], () => {
  error.value = ''
})
function editTransfer(transfer: Transfer) {
  editingTransfer.value = transfer
  transferDialog.value = true
}
function editAdjustment(adjustment: BalanceAdjustment) {
  editingAdjustment.value = adjustment
  adjustmentDialog.value = true
}
const historyAccountTitle = (account: Account) =>
  `${account.name}${account.isGoal ? ` (${translate('Goal')})` : ''}${account.archived ? ` (${translate('Archived')})` : ''}`
const { accounts: historyAccounts, run: loadHistoryAccounts } = useAccounts({ includeGoals: true })
const url = () =>
  `/accounts/movements?page=${page.value}${accountFilter.value ? `&accountId=${encodeURIComponent(accountFilter.value)}` : ''}`
type AccountHistory = {
  items: ((Transfer & { kind: 'transfer' }) | BalanceAdjustment)[]
  totalPages: number
  page: number
}
async function localHistory(key: string) {
  const query = new URLSearchParams(key.split('?')[1])
  const accountId = query.get('accountId')
  const requestedPage = Number(query.get('page'))
  const snapshot = await readLocalTransactionSnapshot()
  if (!snapshot?.data.ledger) return null

  const { adjustments, transfers } = snapshot.data.ledger
  const items: (AccountHistory['items'][number] & { createdAt: string })[] = adjustments
    .filter(row => !accountId || row.accountId === accountId)
    .map(row => ({
      ...row,
      date: row.effectiveDate,
      previousBalance: row.previousBalance / 100,
      balance: row.balance / 100
    }))
  const catalog = new Map(historyAccounts.value.map(account => [account.id, account]))
  for (const row of transfers) {
    if (accountId && row.sourceId !== accountId && row.destinationId !== accountId) continue
    const source = catalog.get(row.sourceId)
    const destination = catalog.get(row.destinationId)
    if (!source || !destination) return null
    items.push({ ...row, amount: row.amount / 100, kind: 'transfer', source, destination })
  }
  items.sort(
    (a, b) =>
      Date.parse(b.date) - Date.parse(a.date) ||
      Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
      (a.id < b.id ? 1 : a.id === b.id ? 0 : -1)
  )
  const totalPages = Math.max(1, Math.ceil(items.length / 15))
  const actualPage = Math.min(totalPages, Math.max(1, Math.floor(requestedPage) || 1))
  return {
    savedAt: snapshot.savedAt,
    data: {
      items: items.slice((actualPage - 1) * 15, actualPage * 15),
      totalPages,
      page: actualPage
    }
  }
}
const {
  data: history,
  loading: historyLoading,
  hasLoaded: historyLoaded,
  run: load,
  error: transfersError
} = useAsyncData<AccountHistory>(
  (signal, key) => fetchJson(key ?? url(), { signal }),
  { items: [], totalPages: 1, page: 1 },
  { cacheKey: url, localData: localHistory }
)
async function refresh() {
  await Promise.all([run(), loadHistoryAccounts(), load()])
}
const movementPath = (movement: (Transfer & { kind: 'transfer' }) | BalanceAdjustment) =>
  movement.kind === 'transfer'
    ? `/transfers/${movement.id}`
    : `/accounts/balance-adjustments/${encodeURIComponent(movement.id)}`
const visibleMovements = computed(() => {
  const rows = new Map(history.value.items.map(row => [movementPath(row), row]))
  const catalog = new Map(historyAccounts.value.map(account => [account.id, account]))
  for (const op of pendingActivity.value) {
    if (
      op.status === 'blocked' ||
      op.method === 'DELETE' ||
      !/^\/(transfers(?:\/[^/]+)?|accounts\/balance-adjustments\/[^/]+)$/.test(op.path)
    )
      continue
    try {
      const body = JSON.parse(op.body ?? '{}')
      if (!body || typeof body.date !== 'string') continue
      if (op.path.startsWith('/accounts/')) {
        const original = rows.get(op.path)
        const balance = parseMoneyInput(body.balance)
        if (original && original.kind !== 'transfer' && balance !== null)
          rows.set(op.path, { ...original, balance, date: body.date })
        continue
      }
      const id = op.method === 'POST' ? body.id : op.path.split('/')[2]
      const key = '/transfers/' + id
      const source = catalog.get(body.sourceId)
      const destination = catalog.get(body.destinationId)
      const amount = parseMoneyInput(body.amount)
      if (!source || !destination || !id || amount === null) continue
      if (
        accountFilter.value &&
        accountFilter.value !== source.id &&
        accountFilter.value !== destination.id
      ) {
        rows.delete(key)
        continue
      }
      if (!rows.has(key) && page.value !== 1) continue
      rows.set(key, {
        id,
        kind: 'transfer',
        source,
        destination,
        amount,
        sourceId: source.id,
        destinationId: destination.id,
        comment: body.comment ?? '',
        date: body.date
      })
    } catch {
      // Keep unreadable entries available for recovery in Pending Changes.
    }
  }
  return [...rows.values()]
    .filter(movement => !hiddenAccountMovementPaths.value.has(movementPath(movement)))
    .sort((a, b) => Date.parse(b.date) - Date.parse(a.date))
})
watch([() => history.value.page, historyLoading], ([actual, loading]) => {
  if (!loading && !transfersError.value && actual !== page.value) page.value = actual
})
watch(accountFilter, () => {
  page.value = 1
  void load()
})
watch(page, () => void load())
onMounted(refresh)
async function mutate(path: string, method: string, body?: unknown) {
  busy.value = true
  error.value = ''
  try {
    const res = await api(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
    if (!res.ok) throw new Error((await res.json()).error)
    deleting.value = null
    archiving.value = null
    restoring.value = null
    deletingAccount.value = null
    deletingAdjustment.value = null
    if (!isQueuedResponse(res)) void refresh()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function remove() {
  if (!deleting.value) return
  await scheduleMovementRemoval(`/transfers/${deleting.value.id}`, 'transfer', {
    previousTransfer: deleting.value
  })
}
async function restore() {
  if (restoring.value)
    await mutate(`/accounts/${restoring.value.id}`, 'PUT', {
      archived: false,
      mutationId: crypto.randomUUID(),
      editedAt: new Date().toISOString()
    })
}
async function removeAccount() {
  if (deletingAccount.value) await mutate(`/accounts/${deletingAccount.value.id}`, 'DELETE')
}
async function removeAdjustment() {
  if (!deletingAdjustment.value) return
  const adjustment = deletingAdjustment.value
  if (historyAccounts.value.find(account => account.id === adjustment.accountId)?.archived) {
    error.value = 'Restore the archived account before changing its balance.'
    return
  }
  await scheduleMovementRemoval(
    `/accounts/balance-adjustments/${encodeURIComponent(adjustment.id)}`,
    `balance adjustment for ${adjustment.accountName}`,
    { previousAdjustment: adjustment }
  )
}
async function scheduleMovementRemoval(path: string, label: string, body?: unknown) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    await scheduleAccountMovementDelete(path, label, body)
    deleting.value = null
    deletingAdjustment.value = null
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function archive() {
  if (archiving.value)
    await mutate(`/accounts/${archiving.value.id}`, 'PUT', {
      archived: true,
      mutationId: crypto.randomUUID(),
      editedAt: new Date().toISOString()
    })
}
</script>

<style scoped>
.account-movements :deep(.app-card-heading-with-actions) {
  flex: 1 0 auto;
  white-space: nowrap;
}
.history-account-filter {
  flex: 0 0 155px;
  width: 155px;
  max-width: 100%;
}
.transfer-history-row:hover {
  background: rgba(var(--v-theme-on-surface), 0.03);
}
.account-summary {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
