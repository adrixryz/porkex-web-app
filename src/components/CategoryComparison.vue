<template>
  <AppCard
    class="fill-height category-comparison"
    role="region"
    :aria-label="translate('Category Comparison')"
    :title="translate('Category Comparison')"
    title-class="font-weight-bold"
  >
    <template #header-actions>
      <div class="comparison-filters">
        <AppPeriodNavigation
          :label="periodLabel"
          :can-go-forward="offset < 0"
          :can-go-back="canGoBack"
          class="comparison-navigation"
          @previous="navigate(-1)"
          @next="navigate(1)"
        />
        <div class="comparison-controls">
          <AppSelect
            :model-value="mode"
            :items="periodOptions"
            :label="translate('Period')"
            density="compact"
            hide-details
            class="comparison-selector"
            @update:model-value="selectMode"
          />
          <AppSegmentedControl
            :model-value="type"
            :items="[
              { label: translate('Expense'), value: 'Expense' },
              { label: translate('Income'), value: 'Income' }
            ]"
            :label="translate('Comparison type')"
            compact
            block
            @update:model-value="selectType"
          />
        </div>
      </div>
    </template>
    <AppCardBody
      ref="comparisonBody"
      padding="pa-0"
      class="comparison-body"
      :style="{ minHeight: retainedBodyHeight ? retainedBodyHeight + 'px' : undefined }"
    >
      <v-progress-linear v-if="loading" class="comparison-progress" indeterminate height="2" />
      <v-alert v-if="error" type="error" density="compact" class="ma-4">{{
        translate(error)
      }}</v-alert>
      <AppEmptyState
        v-else-if="!loading && !rows.length"
        :description="translate('No {0} data to compare yet', { 0: translate(type.toLowerCase()) })"
        padding="8"
      />
      <div v-if="rows.length" class="comparison-content">
        <div class="comparison-table-container">
          <v-table theme="dark" class="bg-surface comparison-table">
            <thead>
              <tr>
                <th class="text-left font-weight-bold">{{ translate('Category') }}</th>
                <th class="text-right font-weight-bold">{{ previousLabel }}</th>
                <th class="text-right font-weight-bold">{{ currentLabel }}</th>
                <th class="text-right font-weight-bold">{{ translate('Change') }}</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="category in rows" :key="category.name">
                <td>
                  <div class="d-flex align-center">
                    <CategoryDot :color="category.color" />{{ category.name }}
                  </div>
                </td>
                <td class="text-right text-on-surface-variant">
                  {{ cs }}{{ formatMoney(category.previous) }}
                  <span class="comparison-share"
                    >{{ share(category.previous, totals.previous) }}%</span
                  >
                </td>
                <td class="text-right font-weight-bold">
                  {{ cs }}{{ formatMoney(category.current) }}
                  <span class="comparison-share"
                    >{{ share(category.current, totals.current) }}%</span
                  >
                </td>
                <td class="text-right">
                  <CategoryComparisonChange :value="category.changePercent" :type="type" />
                </td>
              </tr>
            </tbody>
            <tfoot>
              <tr>
                <td class="font-weight-bold">{{ translate('Total') }}</td>
                <td class="text-right text-on-surface-variant">
                  {{ cs }}{{ formatMoney(totals.previous / 100) }}
                </td>
                <td class="text-right font-weight-bold">
                  {{ cs }}{{ formatMoney(totals.current / 100) }}
                </td>
                <td class="text-right">
                  <CategoryComparisonChange :value="totalChange" :type="type" />
                </td>
              </tr>
            </tfoot>
          </v-table>
        </div>
        <div class="comparison-chart-container">
          <CategoryComparisonChart
            :rows="rows"
            :current-label="currentLabel"
            :previous-label="previousLabel"
            :current-range="rangeLabel('current')"
            :previous-range="rangeLabel('previous')"
          />
        </div>
      </div>
    </AppCardBody>
  </AppCard>
</template>
<script setup lang="ts">
import { t as translate } from '@/i18n'
const props = defineProps<{ accountId?: string | null }>()
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useRoute, useRouter, type LocationQueryRaw } from 'vue-router'
import CategoryComparisonChange from './CategoryComparisonChange.vue'
import CategoryComparisonChart from './CategoryComparisonChart.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppCardBody from '@/components/ui/AppCardBody.vue'
import AppEmptyState from '@/components/ui/AppEmptyState.vue'
import AppSelect from '@/components/ui/AppSelect.vue'
import AppSegmentedControl from '@/components/ui/AppSegmentedControl.vue'
import AppPeriodNavigation from '@/components/ui/AppPeriodNavigation.vue'
import CategoryDot from '@/components/CategoryDot.vue'
import { useAsyncData } from '@/composables/useAsyncData'
import { fetchJson, getUser } from '@/utils/api'
import { localMovementChanges } from '@/composables/pendingTransactions'
import type { Transaction } from '@/types'
import { readLocalTransactionSnapshot } from '@/utils/localTransactions'
import type { CacheEntry } from '@/utils/cache'
import { todayInput, formatPeriodLabel, toDateInput } from '@/utils/date'
import { getFirstDayOfWeek, weekStartIndex } from '@/utils/preferences'
import { useCurrencySymbol, formatMoney } from '@/utils/currency'
interface Comparison {
  mode: 'day' | 'month' | 'week' | 'year'
  type?: 'Expense' | 'Income'
  anchor?: string
  earliestDate?: string | null
  ranges: { current: { from: string; to: string }; previous: { from: string; to: string } }
  partial: boolean
  categoryComparison: {
    name: string
    color: string
    current: number
    previous: number
    changePercent: number | null
  }[]
}
const route = useRoute(),
  router = useRouter(),
  cs = useCurrencySymbol()
const mode = computed(() =>
  route.query.comparison === 'day' ||
  route.query.comparison === 'week' ||
  route.query.comparison === 'year'
    ? route.query.comparison
    : 'month'
)
const type = computed(() => (route.query.comparisonType === 'Income' ? 'Income' : 'Expense'))
function anchorFor(value: number) {
  const today = new Date(`${todayInput()}T00:00:00Z`)
  if (mode.value === 'year') return new Date(Date.UTC(today.getUTCFullYear() + value, 0, 1))
  if (mode.value === 'month')
    return new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + value, 1))
  const days =
    mode.value === 'week' ? -((today.getUTCDay() - weekStartIndex() + 7) % 7) + value * 7 : value
  return new Date(today.getTime() + days * 86400000)
}
const offset = computed(() => {
  const value =
    typeof route.query.comparisonOffset === 'string' ? Number(route.query.comparisonOffset) : 0
  const date = anchorFor(value)
  return Number.isSafeInteger(value) &&
    value <= 0 &&
    Number.isFinite(date.getTime()) &&
    date.getUTCFullYear() >= 100
    ? value
    : 0
})
const anchor = computed(() => anchorFor(offset.value))
function labelFor(date: Date) {
  const end = mode.value === 'week' ? new Date(date.getTime() + 6 * 86400000) : date
  return formatPeriodLabel(mode.value, date, end)
}
const periodLabel = computed(() => labelFor(anchor.value))
const periodName = computed(() => mode.value[0]!.toUpperCase() + mode.value.slice(1))
const currentLabel = computed(() =>
  offset.value < 0
    ? labelFor(anchor.value)
    : mode.value === 'day'
      ? translate('Today')
      : translate(`This ${periodName.value}`)
)
const previousLabel = computed(() =>
  offset.value < 0
    ? labelFor(anchorFor(offset.value - 1))
    : mode.value === 'day'
      ? translate('Yesterday')
      : translate(`Last ${periodName.value}`)
)
const periodOptions = computed(() =>
  [
    { title: 'By Day', value: 'day' },
    { title: 'By Week', value: 'week' },
    { title: 'By Month', value: 'month' },
    { title: 'By Year', value: 'year' }
  ].map(item => ({ ...item, title: translate(item.title) }))
)
const key = () =>
  `/analytics/category-comparison?mode=${mode.value}&type=${type.value}&weekStart=${getFirstDayOfWeek()}&anchor=${toDateInput(anchor.value)}&today=${todayInput()}${props.accountId ? `&accountId=${encodeURIComponent(props.accountId)}` : ''}`

async function localComparison(): Promise<CacheEntry<Comparison> | null> {
  const snapshot = await readLocalTransactionSnapshot()
  return snapshot && { savedAt: snapshot.savedAt, data: compareRows(snapshot.data.items) }
}

function compareRows(items: Transaction[]): Comparison {
  const comparisonMode = mode.value
  const comparisonType = type.value
  const accountId = props.accountId
  const mainId = `main-${getUser()?.id}`
  const currentStart = toDateInput(anchor.value)
  const previousStart = toDateInput(anchorFor(offset.value - 1))
  const fullEnd = anchorFor(offset.value + 1)
  const previousEnd = toDateInput(new Date(anchor.value.getTime() - 86400000))
  const fullLastDay = toDateInput(new Date(fullEnd.getTime() - 86400000))
  const today = todayInput()
  const currentEnd = today < fullLastDay ? today : fullLastDay

  let earliestDate: string | null = null
  const groups = new Map<
    number,
    { name: string; color: string; current: number; previous: number }
  >()
  for (const row of items) {
    if (row.type !== comparisonType || (accountId && (row.accountId ?? mainId) !== accountId))
      continue
    const day = toDateInput(row.date)
    if (!earliestDate || day < earliestDate) earliestDate = day
    if (day < previousStart || day > currentEnd || !row.category) continue
    const group = groups.get(row.categoryId) ?? {
      name: row.category.name,
      color: row.category.color || '#5F6368',
      current: 0,
      previous: 0
    }
    group[day < currentStart ? 'previous' : 'current'] += Math.round(row.amount * 100)
    groups.set(row.categoryId, group)
  }
  const categoryComparison = [...groups.values()]
    .sort(
      (a, b) => b.current - a.current || b.previous - a.previous || a.name.localeCompare(b.name)
    )
    .map(({ name, color, current, previous }) => ({
      name,
      color,
      current: current / 100,
      previous: previous / 100,
      changePercent: previous
        ? Math.round(((current - previous) / previous) * 10000) / 100
        : current
          ? null
          : 0
    }))
  return {
    mode: comparisonMode,
    type: comparisonType,
    anchor: currentStart,
    earliestDate,
    partial: currentEnd !== fullLastDay,
    ranges: {
      current: { from: currentStart, to: currentEnd },
      previous: { from: previousStart, to: previousEnd }
    },
    categoryComparison
  }
}

const {
  data: confirmedComparison,
  loading,
  error,
  run
} = useAsyncData<Comparison>(
  (signal, cacheKey) =>
    fetchJson(cacheKey?.slice('full-previous:'.length) ?? key(), {
      signal
    }),
  { cacheKey: () => `full-previous:${key()}`, localData: localComparison }
)
const data = computed(() =>
  localMovementChanges.value
    ? compareRows(localMovementChanges.value.items)
    : confirmedComparison.value
)
const rows = computed(() =>
  data.value?.mode === mode.value &&
  (data.value.type ?? 'Expense') === type.value &&
  data.value.anchor === toDateInput(anchor.value)
    ? data.value.categoryComparison
    : []
)
const canGoBack = computed(
  () =>
    !loading.value &&
    data.value?.anchor === toDateInput(anchor.value) &&
    (data.value.type ?? 'Expense') === type.value &&
    !!data.value.earliestDate &&
    toDateInput(anchor.value) > data.value.earliestDate
)
const totals = computed(() =>
  rows.value.reduce(
    (sum, row) => ({
      current: sum.current + Math.round(row.current * 100),
      previous: sum.previous + Math.round(row.previous * 100)
    }),
    { current: 0, previous: 0 }
  )
)
const totalChange = computed(() => {
  const { current, previous } = totals.value
  return previous === 0
    ? current === 0
      ? 0
      : null
    : Math.round(((current - previous) / previous) * 10000) / 100
})
const share = (amount: number, totalCents: number) =>
  totalCents > 0 ? Math.round((Math.round(amount * 100) / totalCents) * 100) : 0
function rangeLabel(period: 'current' | 'previous') {
  const range = data.value?.ranges?.[period]
  return range ? (range.from === range.to ? range.from : `${range.from} — ${range.to}`) : ''
}
function selectType(value: unknown) {
  if (value !== 'Expense' && value !== 'Income') return
  const query: LocationQueryRaw = { ...route.query }
  if (value === 'Income') query.comparisonType = 'Income'
  else delete query.comparisonType
  void router.push({ query })
}
function navigate(direction: number) {
  if (direction < 0 && !canGoBack.value) return
  const next = Math.min(0, offset.value + direction)
  if (
    next === offset.value ||
    !Number.isFinite(anchorFor(next).getTime()) ||
    anchorFor(next).getUTCFullYear() < 100
  )
    return
  const query: LocationQueryRaw = { ...route.query }
  if (next === 0) delete query.comparisonOffset
  else query.comparisonOffset = String(next)
  void router.push({ query })
}
function selectMode(value: unknown) {
  if (!['day', 'month', 'week', 'year'].includes(String(value)) || value === mode.value) return
  const query: LocationQueryRaw = { ...route.query, comparison: String(value) }
  delete query.anchor
  delete query.comparisonOffset
  void router.push({ query })
}
const comparisonBody = ref<InstanceType<typeof AppCardBody>>()
const retainedBodyHeight = ref(0)
let comparisonRequest = 0
let changingComparison = false

function releaseUnusedSpace() {
  const element = comparisonBody.value?.$el
  const page = document.scrollingElement
  if (changingComparison || !retainedBodyHeight.value || !element || !page) return
  // Keep only the height the viewport still needs to avoid clamping its scroll.
  const remaining = window.scrollY + window.innerHeight - page.scrollHeight
  retainedBodyHeight.value = Math.max(0, Math.ceil(retainedBodyHeight.value + remaining))
}

watch(key, async () => {
  const request = ++comparisonRequest
  changingComparison = true
  retainedBodyHeight.value = comparisonBody.value?.$el?.getBoundingClientRect().height ?? 0
  try {
    await run()
    await nextTick()
  } finally {
    if (request === comparisonRequest) {
      changingComparison = false
      releaseUnusedSpace()
    }
  }
})
onMounted(() => {
  void run()
  window.addEventListener('scroll', releaseUnusedSpace, { passive: true })
})
onUnmounted(() => window.removeEventListener('scroll', releaseUnusedSpace))
</script>
<style scoped>
.comparison-body {
  position: relative;
}
.comparison-progress {
  position: absolute;
  inset: 0 0 auto;
}
.comparison-filters {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
  margin-left: auto;
  align-items: center;
}
.comparison-navigation {
  flex: 0 1 auto;
}
.comparison-controls {
  display: grid;
  grid-template-columns: minmax(0, 150fr) minmax(0, 184fr);
  align-items: center;
  gap: 12px;
  flex: 0 1 346px;
  width: 346px;
  max-width: 100%;
  min-width: 0;
}
.comparison-selector {
  width: 100%;
  min-width: 0;
}
.comparison-content {
  display: grid;
  grid-template-columns: minmax(0, 3fr) minmax(0, 2fr);
  align-items: start;
}
.comparison-table-container {
  container-type: inline-size;
  min-width: 0;
}
.comparison-chart-container {
  padding: 24px;
  min-width: 0;
  border-left: 1px solid rgb(var(--v-theme-outline-variant));
}
.comparison-share::before {
  content: '· ';
}
.comparison-table :deep(td),
.comparison-table :deep(th) {
  padding-inline: 12px;
  white-space: nowrap;
}
.comparison-table :deep(th:first-child),
.comparison-table :deep(td:first-child) {
  padding-left: 24px;
}
.comparison-table :deep(th:last-child),
.comparison-table :deep(td:last-child) {
  padding-right: 24px;
}
.comparison-table :deep(tfoot td) {
  border-top: 1px solid rgb(var(--v-theme-outline-variant));
}
/* Narrow cards put the name above the three values, keeping the full
   category name and both percentages available without swiping sideways. */
@container (max-width: 560px) {
  .comparison-table :deep(table) {
    table-layout: fixed;
    width: 100%;
  }
  .comparison-table :deep(tr) {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    align-items: center;
    padding: 10px 8px;
    border-bottom: 1px solid rgba(var(--v-border-color), var(--v-border-opacity));
  }
  .comparison-table :deep(tr > :is(td, th)) {
    height: auto !important;
    border: 0 !important;
    padding: 0 4px;
    font-size: min(14px, 4cqi);
    line-height: 1.45;
    white-space: normal;
    overflow-wrap: anywhere;
  }
  .comparison-table :deep(tr > th:first-child) {
    position: absolute;
    clip-path: inset(50%);
    width: 1px;
    height: 1px !important;
    overflow: hidden;
  }
  .comparison-table :deep(tr > td:first-child) {
    grid-column: 1 / -1;
    padding-bottom: 4px;
  }
  .comparison-table :deep(tr > td:not(:first-child)) {
    white-space: nowrap;
    font-size: min(14px, 3.7cqi);
  }
  .comparison-share {
    display: block;
    font-weight: normal;
    opacity: 0.8;
  }
  .comparison-share::before {
    content: none;
  }
}
@media (max-width: 959px) {
  .comparison-content {
    grid-template-columns: minmax(0, 1fr);
  }
  .comparison-chart-container {
    border-left: none;
    border-top: 1px solid rgb(var(--v-theme-outline-variant));
  }
}
@media (max-width: 599px) {
  .comparison-filters {
    width: 100%;
    justify-content: center;
  }
  .comparison-navigation {
    flex: 1 1 100%;
    justify-content: center;
  }
  .comparison-controls {
    grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  }
  .comparison-selector :deep(.v-field) {
    --v-field-padding-start: 12px;
    --v-field-padding-end: 8px;
  }
  .comparison-selector :deep(.v-field__input) {
    font-size: 0.75rem;
    padding-inline: 8px 0 !important;
  }
  .comparison-selector :deep(.v-select__selection-text) {
    font-size: 0.75rem;
  }
}
</style>
