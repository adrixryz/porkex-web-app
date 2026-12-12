<template>
  <AppPage>
    <!-- LOADING SKELETON -->
    <AppPageSkeleton v-if="loading && !hasLoaded && !pendingActivity.length" page="dashboard" />

    <!-- ACTUAL CONTENT -->
    <template v-else>
      <DashboardOverview>
        <template #account>
          <div class="balance-controls d-flex align-center ga-2">
            <AppSelect
              v-model="selectedAccountId"
              :items="balanceOptions"
              item-title="name"
              item-value="id"
              :aria-label="translate('Balance account')"
              hide-details
              density="compact"
              class="balance-select"
            />
            <AppIconButton
              :icon="hideBalances ? mdiEyeOffOutline : mdiEyeOutline"
              :label="hideBalances ? translate('Show balances') : translate('Hide balances')"
              :size="32"
              @click="toggleBalances"
            />
          </div>
          <h1
            class="dashboard-total text-h3 font-weight-bold"
            :style="{ '--balance-length': balanceText.length }"
            :class="
              !hideBalances && dashboardAvailable && displayedBalance < 0
                ? 'text-error'
                : 'text-on-surface'
            "
          >
            {{ balanceText }}
          </h1>
        </template>
        <template #period>
          <AppSegmentedControl
            v-model="dashboardPeriod"
            :label="translate('Dashboard period')"
            :items="[
              { label: translate('Day'), value: 'day' },
              { label: translate('Week'), value: 'week' },
              { label: translate('Month'), value: 'month' },
              { label: translate('Year'), value: 'year' }
            ]"
            block
            :height="44"
          />
          <AppPeriodNavigation
            :label="periodLabel"
            :can-go-forward="periodOffset < 0"
            :can-go-back="canGoBack"
            class="dashboard-period-navigation"
            @previous="canGoBack && periodOffset--"
            @next="periodOffset < 0 && periodOffset++"
          />
        </template>
        <template #stats>
          <v-col cols="4">
            <AppStatCard
              :label="translate('Income')"
              :value-sizing-length="kpiValueLength"
              responsive
              compact
              :value="
                hideBalances
                  ? '****'
                  : !dashboardAvailable
                    ? '—'
                    : `+${cs}${formatMoney(summary.totalIncome)}`
              "
              :icon="mdiArrowUpCircleOutline"
              color="success"
              value-class="text-success"
            />
          </v-col>
          <v-col cols="4">
            <AppStatCard
              :label="translate('Expenses')"
              :value-sizing-length="kpiValueLength"
              responsive
              compact
              :value="
                hideBalances
                  ? '****'
                  : !dashboardAvailable
                    ? '—'
                    : `-${cs}${formatMoney(summary.totalExpense)}`
              "
              :icon="mdiArrowDownCircleOutline"
              color="error"
              value-class="text-error"
            />
          </v-col>
          <v-col cols="4">
            <AppStatCard
              :label="translate('Transactions')"
              :value-sizing-length="kpiValueLength"
              responsive
              compact
              :value="hideBalances ? '****' : !dashboardAvailable ? '—' : summary.transactionCount"
              :icon="mdiReceiptTextOutline"
              color="primary"
              value-class="text-on-surface"
            />
          </v-col>
        </template>
      </DashboardOverview>
      <v-alert v-if="(dbError || budgetsError) && !projectedDashboard" type="warning" class="mb-4">
        {{ translate(dbError || budgetsError) }}
      </v-alert>

      <!-- MAIN TWO COLUMNS -->
      <v-row v-if="dashboardAvailable || pendingActivity.length" class="dashboard-details">
        <v-col cols="12" md="8" order="2" order-md="1">
          <AppCard
            :title="translate('Recent Transactions')"
            title-class="font-weight-bold"
            keep-actions-inline
            class="overflow-hidden fill-height"
          >
            <template #header-actions>
              <AppButton
                variant="text"
                :framed="false"
                size="small"
                color="primary"
                :to="{
                  path: '/transactions',
                  query:
                    selectedAccountId === 'global'
                      ? {}
                      : { account: catalogSlug(selectedAccountId, accounts) }
                }"
              >
                {{ translate('View All') }}
              </AppButton>
            </template>
            <AppCardBody v-if="dashboardAvailable || visibleRecent.length" padding="pa-0">
              <v-list lines="two" bg-color="transparent" class="py-0">
                <AppEmptyState
                  v-if="visibleRecent.length === 0"
                  :icon="mdiReceiptTextClockOutline"
                  :title="translate('No transactions yet')"
                  :description="
                    translate('Add your first movement to start tracking your balance.')
                  "
                  padding="10"
                />
                <template v-for="(tx, i) in visibleRecent" :key="tx.id">
                  <v-list-item
                    class="px-6 py-3 hover-item recent-transaction-item"
                    tabindex="0"
                    @dblclick="onRecentDoubleClick($event, tx)"
                    @pointerup="onRecentTouch($event, tx)"
                    @pointercancel="lastTouch = null"
                    @keydown.enter.self.prevent="editRecent(tx)"
                  >
                    <TransactionSummary
                      :transaction="tx"
                      compact-spacing
                      align-comments
                      :hide-amounts="hideBalances"
                    >
                      <template v-if="tx.id < 0 && !tx.recurringId" #status>
                        <PendingTransactionButton />
                      </template>
                    </TransactionSummary>
                  </v-list-item>
                  <v-divider
                    v-if="i < visibleRecent.length - 1"
                    class="border-outline-variant"
                  ></v-divider>
                </template>
              </v-list>
            </AppCardBody>
          </AppCard>
        </v-col>

        <!-- PIE CHART -->
        <v-col v-if="dashboardAvailable" cols="12" md="4" order="1" order-md="2">
          <AppCard
            :title="translate('Transactions Breakdown')"
            title-class="font-weight-bold"
            keep-actions-inline
            class="fill-height"
          >
            <template #header-actions
              ><AppButton
                variant="text"
                :framed="false"
                size="small"
                color="primary"
                to="/analytics"
                >{{ translate('View More') }}</AppButton
              ></template
            >
            <AppCardBody padding="px-6 py-4" class="d-flex flex-column align-center justify-center">
              <AppSegmentedControl
                v-model="breakdownType"
                :label="translate('Transaction breakdown type')"
                :height="44"
                :items="[
                  { label: translate('Expense'), value: 'Expense' },
                  { label: translate('Income'), value: 'Income' }
                ]"
                class="mb-2"
              />
              <p class="text-h5 text-center font-weight-bold mb-2">
                {{ hideBalances ? '****' : cs + formatMoney(breakdownTotal) }}
              </p>
              <div
                v-if="chartData.labels.length === 0"
                class="text-center text-on-surface-variant py-4"
              >
                <v-icon :icon="mdiChartPie" size="48" class="mb-2 opacity-50"></v-icon>
                <p>
                  {{
                    breakdownType === 'Expense'
                      ? translate('Add expenses to see your statistics.')
                      : translate('Add income to see your statistics.')
                  }}
                </p>
              </div>
              <div v-else class="dashboard-breakdown-chart" role="img" :aria-label="pieAriaLabel">
                <Pie :data="chartData" :options="chartOptions" />
              </div>
              <div v-if="chartData.labels.length > 0" class="mt-3 w-100">
                <div
                  v-for="(item, i) in breakdownItems"
                  :key="i"
                  class="d-flex align-center mb-1 justify-space-between w-100"
                >
                  <div class="d-flex align-center">
                    <div
                      class="rounded-circle mr-3"
                      :style="`width: 10px; height: 10px; background-color: ${item.color}`"
                    ></div>
                    <span class="text-caption text-on-surface">{{ item.label }}</span>
                  </div>
                  <span class="font-weight-bold text-caption">{{
                    hideBalances ? '****' : cs + formatMoney(item.value)
                  }}</span>
                </div>
              </div>
            </AppCardBody>
          </AppCard>
        </v-col>
      </v-row>
      <!-- BUDGETS AT A GLANCE -->
      <v-row v-if="budgetsLoaded || budgetsStale || projectedDashboard">
        <v-col cols="12">
          <AppCard
            :title="translate('Budget Summary')"
            title-class="font-weight-bold"
            keep-actions-inline
            class="overflow-hidden"
          >
            <template #header-actions>
              <AppButton
                variant="text"
                :framed="false"
                size="small"
                color="primary"
                :to="{
                  path: '/budgets',
                  query: {
                    period: budgetPeriod,
                    ...(selectedAccountId === 'global'
                      ? {}
                      : { account: catalogSlug(selectedAccountId, accounts) })
                  }
                }"
              >
                {{ translate('Manage Budgets') }}
              </AppButton>
            </template>
            <AppCardBody>
              <AppEmptyState
                v-if="!summaryBudgets.length"
                :icon="mdiPiggyBankOutline"
                :title="translate('No budgets yet')"
                :description="translate('Add a new budget to start tracking your spending limits.')"
                padding="8"
              />
              <div v-else class="d-flex flex-column ga-5">
                <div v-for="b in summaryBudgets" :key="b.id">
                  <div class="budget-summary-row mb-1">
                    <div class="budget-summary-label">
                      <span class="text-body-2 font-weight-medium"
                        >{{ b.category.name
                        }}<span
                          v-if="selectedAccountId === 'global'"
                          class="text-caption text-medium-emphasis"
                        >
                          · {{ b.account?.name || 'Main' }}</span
                        ><span class="text-caption text-medium-emphasis">
                          · {{ budgetPeriodName(b.period) }}</span
                        ></span
                      >
                      <span
                        class="text-caption"
                        :class="
                          b.overBudget ? 'text-error font-weight-medium' : 'text-on-surface-variant'
                        "
                      >
                        ·
                        <template v-if="b.overBudget"
                          >{{ translate('Over by') }}
                          {{
                            hideBalances ? '****' : cs + formatMoney(Math.abs(b.remaining))
                          }}</template
                        >
                        <template v-else
                          >{{ hideBalances ? '****' : cs + formatMoney(b.remaining) }}
                          {{ translate('left') }}</template
                        >
                      </span>
                    </div>
                    <span class="budget-summary-amount text-caption text-on-surface-variant">
                      <span>{{ hideBalances ? '****' : cs + formatMoney(b.spent) }} /</span>
                      <span>{{ hideBalances ? '****' : cs + formatMoney(b.amount) }}</span>
                    </span>
                  </div>
                  <v-progress-linear
                    :model-value="Math.min(b.usagePercent, 100)"
                    :color="b.overBudget ? 'error' : b.usagePercent >= 80 ? 'warning' : 'primary'"
                    bg-color="surface-bright"
                    height="6"
                    rounded
                    :aria-label="
                      translate('{0}: {1}% of the limit used', {
                        0: b.category.name,
                        1: b.usagePercent
                      })
                    "
                  ></v-progress-linear>
                </div>
              </div>
            </AppCardBody>
          </AppCard>
        </v-col>
      </v-row>
    </template>

    <TransactionDialog
      v-model="recentEditorOpen"
      :transaction="editingRecent"
      :type="editingRecent?.type"
      @saved="onRecentSaved"
    />
    <QuickActions
      :default-account-id="selectedAccountId === 'global' ? undefined : selectedAccountId"
    />
  </AppPage>
</template>

<script setup lang="ts">
import { useProjectedBudgets } from '@/composables/useProjectedBudgets'
import { t as translate } from '@/i18n'
import { catalogSlug } from '@/utils/catalogSlugs'
import { dashboardBudgetPeriod, budgetPeriodName } from '@/utils/budgetPeriods'
import { useCategorySortedRecords } from '@/composables/useCategoryOrder'
import AppPageSkeleton from '@/components/AppPageSkeleton.vue'
import { sortTransactions } from '@/utils/transactionQueries'
import PendingTransactionButton from '@/components/PendingTransactionButton.vue'
import {
  localMovementChanges,
  pendingTransactions,
  projectedCreates
} from '@/composables/pendingTransactions'
import { pendingActivity } from '@/composables/usePendingActivity'
import { useRoute, useRouter } from 'vue-router'
import QuickActions from '@/components/QuickActions.vue'
import { watch } from 'vue'
import { useAccounts } from '@/composables/useAccounts'
import { useDashboardAccount } from '@/composables/useDashboardAccount'
import AppSelect from '@/components/ui/AppSelect.vue'
import AppIconButton from '@/components/ui/AppIconButton.vue'

import { ref, onMounted, computed } from 'vue'
import { hiddenTransactionIds } from '@/utils/undoDelete'
import TransactionDialog from '@/components/TransactionDialog.vue'
import { pendingAction } from '@/composables/useSyncCenter'
import { notifyMutation } from '@/utils/mutationFeedback'
import TransactionSummary from '@/components/TransactionSummary.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppCardBody from '@/components/ui/AppCardBody.vue'
import AppEmptyState from '@/components/ui/AppEmptyState.vue'
import AppPage from '@/components/ui/AppPage.vue'
import DashboardOverview from '@/components/DashboardOverview.vue'
import AppStatCard from '@/components/ui/AppStatCard.vue'
import AppPeriodNavigation from '@/components/ui/AppPeriodNavigation.vue'
import AppSegmentedControl from '@/components/ui/AppSegmentedControl.vue'
import { Chart as ChartJS, ArcElement, Tooltip } from 'chart.js'
import type { TooltipItem } from 'chart.js'
import { Pie } from 'vue-chartjs'
import { currentTransactionSnapshot } from '@/utils/localTransactions'
import { fetchJson } from '@/utils/api'
import {
  buildLocalDashboard,
  readLocalDashboard,
  readLocalDashboardBudgets
} from '@/utils/localDashboard'
import { useAsyncData } from '@/composables/useAsyncData'
import type { BudgetsResponse, DashboardResponse, Transaction } from '@/types'
import { formatMoney, useCurrencySymbol } from '@/utils/currency'
import { todayInput, parseDateOnly, toDateOnly, startOfWeek, formatPeriodLabel } from '@/utils/date'
import { getDefaultPeriod, getFirstDayOfWeek } from '@/utils/preferences'
import { themeColors } from '@/utils/color'
import { useTheme } from 'vuetify'
import {
  mdiEyeOutline,
  mdiEyeOffOutline,
  mdiArrowDownCircleOutline,
  mdiArrowUpCircleOutline,
  mdiChartPie,
  mdiPiggyBankOutline,
  mdiReceiptTextClockOutline,
  mdiReceiptTextOutline
} from '@mdi/js'

ChartJS.register(ArcElement, Tooltip)

const theme = useTheme()
const colors = computed(() =>
  themeColors((name: string) => theme.themes.value.dark?.colors?.[name])
)
const cs = useCurrencySymbol()

const EMPTY_DASHBOARD: DashboardResponse = {
  globalBalance: 0,
  totalIncome: 0,
  totalExpense: 0,
  transactionCount: 0,
  recentTransactions: [],
  pieChartData: [],
  incomePieChartData: []
}

const route = useRoute(),
  router = useRouter()
const {
  accounts,
  data: confirmedAccounts,
  activeAccounts: activeCatalog,
  hasLoaded: accountsLoaded,
  loading: accountsLoading,
  error: accountsError,
  run: fetchAccounts
} = useAccounts({ includeGoals: true })
// Goals contribute to Total (including both sides of a pending transfer),
// but cannot be selected for a standalone transaction dashboard.
const activeAccounts = computed(() => activeCatalog.value.filter(row => !row.isGoal))
const balanceOptions = computed(() => [{ id: 'global', name: 'Total' }, ...activeAccounts.value])
const selectedAccountId = useDashboardAccount()
const pendingScopeChange = computed(() => {
  const selected = selectedAccountId.value
  const confirmed = new Map(confirmedAccounts.value.map(row => [row.id, row]))
  if (selected !== 'global')
    return !confirmed.has(selected) && accounts.value.some(row => row.id === selected)
  return (
    accounts.value.length !== confirmed.size ||
    accounts.value.some(
      row =>
        !confirmed.has(row.id) ||
        !!row.excludeFromTotalBalance !== !!confirmed.get(row.id)?.excludeFromTotalBalance
    )
  )
})
watch(
  () => route.query.account ?? route.query.accountId,
  value => {
    if (route.name === 'dashboard' && value !== undefined) {
      const query = { ...route.query }
      delete query.accountId
      delete query.account
      void router.replace({ query })
    }
  },
  { immediate: true }
)
watch([activeAccounts, accountsLoaded, accountsLoading], ([accounts, loaded, loading]) => {
  if (
    loaded &&
    !loading &&
    !accountsError.value &&
    selectedAccountId.value !== 'global' &&
    !accounts.some(account => account.id === selectedAccountId.value)
  )
    selectedAccountId.value = 'global'
})
const accountQuery = () =>
  selectedAccountId.value === 'global'
    ? ''
    : `&accountId=${encodeURIComponent(selectedAccountId.value)}`
const defaultPeriod = computed(getDefaultPeriod)
const dashboardPeriod = ref(defaultPeriod.value)
watch(defaultPeriod, value => {
  dashboardPeriod.value = value
})
const periodOffset = ref(0)
watch(dashboardPeriod, () => {
  periodOffset.value = 0
})
const periodAnchor = computed(() => {
  const today = parseDateOnly(todayInput())!
  const offset = periodOffset.value
  if (dashboardPeriod.value === 'day') today.setDate(today.getDate() + offset)
  else if (dashboardPeriod.value === 'week') today.setDate(today.getDate() + offset * 7)
  else if (dashboardPeriod.value === 'month')
    return new Date(today.getFullYear(), today.getMonth() + offset, 1)
  else return new Date(today.getFullYear() + offset, today.getMonth(), 1)
  return today
})
const periodRange = computed(() => {
  const today = periodAnchor.value
  let from = today
  let to = today
  if (dashboardPeriod.value === 'week') {
    from = startOfWeek(today)
    to = new Date(from)
    to.setDate(to.getDate() + 6)
  } else if (dashboardPeriod.value === 'month') {
    from = new Date(today.getFullYear(), today.getMonth(), 1)
    to = new Date(today.getFullYear(), today.getMonth() + 1, 0)
  } else if (dashboardPeriod.value === 'year') {
    from = new Date(today.getFullYear(), 0, 1)
    to = new Date(today.getFullYear(), 11, 31)
  }
  return { from: toDateOnly(from), to: toDateOnly(to) }
})
const periodLabel = computed(() =>
  formatPeriodLabel(dashboardPeriod.value, periodRange.value.from, periodRange.value.to)
)
const dashboardUrl = () =>
  `/dashboard?from=${periodRange.value.from}&to=${periodRange.value.to}&scope=dashboard${accountQuery()}`
const {
  data: db,
  loading,
  hasLoaded,
  savedAt: dashboardSavedAt,
  isStale: dashboardStale,
  error: dbError,
  run: fetchDashboard
} = useAsyncData<DashboardResponse>(
  (signal, key) => fetchJson<DashboardResponse>(key ?? dashboardUrl(), { signal }),
  EMPTY_DASHBOARD,
  { cacheKey: dashboardUrl, localData: readLocalDashboard }
)
const dashboardAvailable = computed(
  () => hasLoaded.value || dashboardStale.value || !!projectedDashboard.value
)
const canGoBack = computed(
  () =>
    !loading.value &&
    !!summary.value.earliestDate &&
    periodRange.value.from > summary.value.earliestDate
)

let hidden = false
try {
  hidden = localStorage.getItem('porkex_hide_balances') === 'true'
} catch {
  /* Device preferences are optional. */
}
const hideBalances = ref(hidden)
function toggleBalances() {
  hideBalances.value = !hideBalances.value
  try {
    localStorage.setItem('porkex_hide_balances', String(hideBalances.value))
  } catch {
    /* Retain the in-memory preference. */
  }
}
const scopedPending = computed(() =>
  pendingTransactions({
    accounts: accounts.value,
    includedOnly: selectedAccountId.value === 'global',
    query: accountQuery(),
    confirmed: db.value.recentTransactions
  })
)
const pendingRecent = computed(() =>
  scopedPending.value.filter(({ transaction }) => {
    const day = transaction.date.slice(0, 10)
    return day >= periodRange.value.from && day <= periodRange.value.to
  })
)
const pendingBalanceDelta = computed(() => {
  if (!dashboardAvailable.value) return 0
  const baseline = db.value.balanceSavedAt ?? dashboardSavedAt.value
  return projectedCreates(scopedPending.value, baseline).reduce(
    (sum, row) => sum + Math.round(row.amount * 100) * (row.type === 'Income' ? 1 : -1),
    0
  )
})
const projectedDashboard = computed(() => {
  const movements =
    localMovementChanges.value?.items ??
    (pendingScopeChange.value ? currentTransactionSnapshot()?.data.items : null)
  if (!movements) return null
  return buildLocalDashboard(
    movements,
    accounts.value,
    selectedAccountId.value === 'global' ? null : selectedAccountId.value,
    periodRange.value.from,
    periodRange.value.to
  )
})
const summary = computed(() => {
  if (projectedDashboard.value) return projectedDashboard.value
  const base = db.value
  const additions = projectedCreates(pendingRecent.value, dashboardSavedAt.value)
  if (!additions.length) return base
  const pieChartData = base.pieChartData.map(item => ({ ...item }))
  const incomePieChartData = (base.incomePieChartData ?? []).map(item => ({ ...item }))
  let income = Math.round(base.totalIncome * 100)
  let expense = Math.round(base.totalExpense * 100)
  for (const row of additions) {
    const cents = Math.round(row.amount * 100)
    if (row.type === 'Income') income += cents
    else expense += cents
    if (!row.category) continue
    const chart = row.type === 'Income' ? incomePieChartData : pieChartData
    const slice = chart.find(item => item.label === row.category?.name)
    if (slice) slice.value = (Math.round(slice.value * 100) + cents) / 100
    else
      chart.push({
        label: row.category.name,
        color: row.category.color || '#ccc',
        value: row.amount
      })
  }
  return {
    ...base,
    totalIncome: income / 100,
    totalExpense: expense / 100,
    transactionCount: base.transactionCount + additions.length,
    pieChartData,
    incomePieChartData
  }
})
const displayedBalance = computed(() => {
  // The same per-account calculation covers transfers, edits and new accounts.
  if (accounts.value.some(row => row.pendingBalanceDelta) || pendingScopeChange.value) {
    const scope = accounts.value.filter(row =>
      selectedAccountId.value === 'global'
        ? !row.excludeFromTotalBalance
        : row.id === selectedAccountId.value
    )
    if (selectedAccountId.value === 'global' && accounts.value.length && !scope.length) return 0
    if (scope.length && scope.every(row => row.projectedBalance !== undefined))
      return scope.reduce((sum, row) => sum + Math.round(row.projectedBalance! * 100), 0) / 100
  }
  return (Math.round(db.value.globalBalance * 100) + pendingBalanceDelta.value) / 100
})
const balanceText = computed(() =>
  hideBalances.value
    ? '****'
    : !dashboardAvailable.value
      ? '—'
      : cs.value + formatMoney(displayedBalance.value)
)
const kpiValueLength = computed(() =>
  hideBalances.value
    ? 4
    : Math.max(
        `+${cs.value}${formatMoney(summary.value.totalIncome)}`.length,
        `-${cs.value}${formatMoney(summary.value.totalExpense)}`.length,
        String(summary.value.transactionCount).length
      )
)
onMounted(() => void fetchAccounts())

// Budgets retain their own cycle; Default Period chooses which
// cycle appears here; the selected period can override it for this visit.
// The client's calendar day and preferred week start anchor it.
const budgetPeriod = computed(() => dashboardBudgetPeriod(dashboardPeriod.value))
const budgetsCacheKey = () =>
  `/budgets?period=${budgetPeriod.value}&weekStart=${getFirstDayOfWeek()}&today=${toDateOnly(periodAnchor.value)}${selectedAccountId.value === 'global' ? '&scope=dashboard' : accountQuery()}`
const {
  data: budgets,
  savedAt: budgetsSavedAt,
  hasLoaded: budgetsLoaded,
  isStale: budgetsStale,
  run: fetchBudgets,
  error: budgetsError
} = useAsyncData<BudgetsResponse>(
  (signal, key) =>
    fetchJson<BudgetsResponse>(key ?? budgetsCacheKey(), {
      signal
    }),
  { budgets: [], totals: [] },
  { cacheKey: budgetsCacheKey, localData: readLocalDashboardBudgets }
)

const visibleRecent = computed(() => {
  const pending = pendingRecent.value
  const editedIds = new Set(
    pending
      .filter(row => row.operation.method === 'PUT')
      .map(row => Number(row.operation.path.split('/')[2]))
  )
  const pendingClientIds = new Set(pending.map(row => row.transaction.clientId).filter(Boolean))
  const confirmed = summary.value.recentTransactions.filter(
    tx =>
      (tx.id > 0 || !!tx.recurringId) &&
      !hiddenTransactionIds.value.has(tx.id) &&
      !editedIds.has(tx.id) &&
      !pendingClientIds.has(tx.clientId)
  )
  // Older transaction dates should not hide unsynchronized movements that
  // still match the Dashboard's account and period.
  return sortTransactions(
    [
      ...confirmed.slice(0, Math.max(0, 8 - pending.length)),
      ...pending.map(row => row.transaction)
    ],
    'date',
    'desc'
  )
})

const recentEditorOpen = ref(false)
const editingRecent = ref<Transaction | null>(null)
let lastTouch: { id: number; time: number; x: number; y: number } | null = null
let lastTouchEdit = -Infinity

function editRecent(tx: Transaction) {
  if (tx.id < 0) {
    const pending = pendingRecent.value.find(row => row.transaction.id === tx.id)
    if (pending) pendingAction.value = { id: pending.operation.id, action: 'edit' }
    return
  }
  editingRecent.value = tx
  recentEditorOpen.value = true
}

function isRecentControl(event: Event) {
  return (
    event.target instanceof Element && !!event.target.closest('button, a, input, [role="button"]')
  )
}

function onRecentDoubleClick(event: MouseEvent, tx: Transaction) {
  if (!isRecentControl(event) && event.timeStamp - lastTouchEdit > 400) editRecent(tx)
}

function onRecentTouch(event: PointerEvent, tx: Transaction) {
  if (event.pointerType !== 'touch' || !event.isPrimary) return
  if (isRecentControl(event)) {
    lastTouch = null
    return
  }
  const tap = { id: tx.id, time: event.timeStamp, x: event.clientX, y: event.clientY }
  if (
    lastTouch?.id === tap.id &&
    tap.time - lastTouch.time <= 350 &&
    Math.hypot(tap.x - lastTouch.x, tap.y - lastTouch.y) <= 24
  ) {
    lastTouchEdit = tap.time
    lastTouch = null
    editRecent(tx)
  } else lastTouch = tap
}

function onRecentSaved(result: { queued: boolean; superseded?: boolean }) {
  notifyMutation(result.queued, 'Transaction updated!', result.superseded)
}

const projectedBudgets = useProjectedBudgets({
  data: budgets,
  savedAt: budgetsSavedAt,
  accounts,
  period: budgetPeriod,
  anchor: () => periodAnchor.value,
  dashboardAccount: () => selectedAccountId.value
})
const summaryBudgets = useCategorySortedRecords(
  () => projectedBudgets.value,
  () => accounts.value
)
const breakdownType = ref('Expense')
const breakdownItems = computed(() =>
  [
    ...(breakdownType.value === 'Income'
      ? (summary.value.incomePieChartData ?? [])
      : summary.value.pieChartData)
  ].sort((a, b) => b.value - a.value || a.label.localeCompare(b.label))
)
const breakdownTotal = computed(
  () =>
    Math.round(breakdownItems.value.reduce((sum, item) => sum + Math.round(item.value * 100), 0)) /
    100
)

const chartData = computed(() => ({
  labels: breakdownItems.value.map(c => c.label),
  datasets: [
    {
      backgroundColor: breakdownItems.value.map(c => c.color),
      data: breakdownItems.value.map(c => c.value),
      borderWidth: breakdownItems.value.length > 1 ? 2 : 0,
      borderColor: colors.value.surface
    }
  ]
}))
const chartOptions = {
  responsive: true,
  maintainAspectRatio: false,
  plugins: {
    legend: { display: false },
    // Show the symbol and grouped digits instead of Chart.js raw numbers.
    tooltip: {
      callbacks: {
        label: (ctx: TooltipItem<'pie'>) =>
          hideBalances.value ? '****' : `${cs.value}${formatMoney(ctx.parsed)}`
      }
    }
  }
}

// The pie is a canvas: screen readers get nothing from it, so the same data is
// exposed as text on the wrapper.
const pieAriaLabel = computed(() => {
  const items = breakdownItems.value
  const label = breakdownType.value === 'Income' ? 'Income' : 'Expense'
  if (!items.length)
    return translate('{0} breakdown: no transactions recorded yet', { 0: translate(label) })
  return translate('{0} breakdown: {1}', {
    0: translate(label),
    1: items
      .map(i => `${i.label} ${hideBalances.value ? '****' : cs.value + formatMoney(i.value)}`)
      .join(', ')
  })
})

const loadDashboard = async () => {
  await Promise.all([fetchDashboard(), fetchBudgets()])
}

watch([dashboardUrl, budgetsCacheKey, todayInput], () => {
  db.value = { ...EMPTY_DASHBOARD }
  budgets.value = { budgets: [], totals: [] }
  void loadDashboard()
})
onMounted(loadDashboard)
</script>

<style scoped>
.dashboard-breakdown-chart {
  position: relative;
  width: 100%;
  max-width: 220px;
  aspect-ratio: 1;
}
@media (600px <= width < 960px) {
  .dashboard-details > .v-col {
    flex-basis: 100%;
    order: 0 !important;
  }
}
.budget-summary-row {
  display: flex;
  align-items: flex-end;
  gap: 12px;
}
.budget-summary-label {
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}
.budget-summary-amount {
  display: flex;
  justify-content: flex-end;
  column-gap: 4px;
  flex-shrink: 0;
  margin-left: auto;
  white-space: nowrap;
  text-align: right;
}
.balance-controls {
  min-height: 44px;
}
.dashboard-total {
  margin: 0;
  font-size: 32px;
  line-height: 1.25;
  white-space: nowrap;
}
.balance-select {
  flex: 0 1 160px;
  width: 160px;
  min-width: 0;
  max-width: 160px;
}
@media (max-width: 599px) {
  .balance-controls {
    min-width: 0;
  }
  .balance-select :deep(.v-field) {
    --v-field-padding-start: 10px;
    --v-field-padding-end: 8px;
  }
  .balance-select :deep(.v-select__selection-text) {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .dashboard-total {
    flex: 0 0 auto;
    margin-left: auto;
    text-align: right;
    font-size: min(24px, calc((100cqi - 140px) / var(--balance-length) / 0.6));
  }
}
.recent-transaction-item {
  touch-action: manipulation;
}
.hover-item {
  transition: background-color 0.2s;
}
.hover-item:hover {
  background-color: rgba(255, 255, 255, 0.04) !important;
}
@media (max-width: 480px) {
  .budget-summary-amount {
    flex-shrink: 1;
    flex-wrap: wrap;
    max-width: min(30%, 88px);
  }
}
</style>
