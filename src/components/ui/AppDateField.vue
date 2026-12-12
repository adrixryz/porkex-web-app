<template>
  <AppTextField
    v-bind="$attrs"
    class="app-date-field"
    :model-value="display"
    :label="label"
    :disabled="disabled"
    readonly
    inputmode="none"
    :aria-haspopup="readonly ? undefined : 'dialog'"
    :aria-expanded="readonly ? undefined : open"
    @click="show"
    @keydown.enter.prevent="show"
    @keydown.space.prevent="show"
    @keydown.down.prevent="show"
  >
    <template #append-inner>
      <v-icon :icon="mdiCalendarMonthOutline" size="19" aria-hidden="true" />
    </template>
  </AppTextField>
  <AppDialog
    v-model="open"
    :aria-label="t('Choose date')"
    max-width="364"
    content-class="pa-3"
    actions-class="px-3 pb-3 pt-0"
  >
    <div class="d-flex align-center justify-space-between mb-2">
      <AppIconButton
        :icon="mdiChevronLeft"
        :label="t('Previous')"
        :disabled="!canMove(-1)"
        @click="move(-1)"
      />
      <div class="d-flex align-center" aria-live="polite">
        <AppButton
          type="button"
          variant="text"
          :framed="false"
          class="px-2"
          :color="mode === 'months' ? 'primary' : undefined"
          @click="toggle('months')"
        >
          {{ months[month] }}
        </AppButton>
        <AppButton
          type="button"
          variant="text"
          :framed="false"
          class="px-2"
          :color="mode === 'years' ? 'primary' : undefined"
          @click="toggle('years')"
        >
          {{ year }}
        </AppButton>
      </div>
      <AppIconButton
        :icon="mdiChevronRight"
        :label="t('Next')"
        :disabled="!canMove(1)"
        @click="move(1)"
      />
    </div>
    <div v-if="mode === 'days'" class="calendar-grid">
      <span
        v-for="(name, index) in weekdays"
        :key="index"
        class="weekday text-medium-emphasis text-center py-2"
        >{{ name }}</span
      >
      <AppButton
        v-for="(date, index) in days"
        :key="date"
        type="button"
        class="calendar-item"
        :style="index === 0 ? { gridColumnStart: offset + 1 } : undefined"
        :aria-label="formatDateOnly(date)"
        :aria-pressed="date === model"
        :aria-current="date === todayInput() ? 'date' : undefined"
        :disabled="!allowed(date)"
        :variant="date === model ? 'flat' : date === todayInput() ? 'outlined' : 'text'"
        :color="date === model || date === todayInput() ? 'primary' : undefined"
        :framed="false"
        @click="select(date)"
        >{{ index + 1 }}</AppButton
      >
    </div>
    <div v-else class="calendar-grid periods">
      <AppButton
        v-for="item in periods"
        :key="item.value"
        type="button"
        class="calendar-item"
        :disabled="!item.enabled"
        :variant="item.active ? 'flat' : 'text'"
        :color="item.active ? 'primary' : undefined"
        :framed="false"
        @click="choosePeriod(item.value)"
        >{{ item.label }}</AppButton
      >
    </div>
    <template #actions>
      <AppButton
        v-if="clearable"
        type="button"
        variant="text"
        :framed="false"
        @click="select('')"
        >{{ t('Clear') }}</AppButton
      >
      <v-spacer />
      <AppButton type="button" variant="text" :framed="false" @click="open = false">{{
        t('Cancel')
      }}</AppButton>
      <AppButton
        type="button"
        color="primary"
        variant="flat"
        :disabled="!allowed(todayInput())"
        @click="select(todayInput())"
        >{{ t('Today') }}</AppButton
      >
    </template>
  </AppDialog>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'
import { mdiCalendarMonthOutline, mdiChevronLeft, mdiChevronRight } from '@mdi/js'
import { t } from '@/i18n'
import { dateLocale, formatDateOnly, parseDateOnly, todayInput, toDateOnly } from '@/utils/date'
import { weekStartIndex } from '@/utils/preferences'
import AppButton from './AppButton.vue'
import AppDialog from './AppDialog.vue'
import AppIconButton from './AppIconButton.vue'
import AppTextField from './AppTextField.vue'

defineOptions({ inheritAttrs: false })
const props = defineProps<{
  label: string
  min?: string
  max?: string
  clearable?: boolean
  readonly?: boolean
  disabled?: boolean
}>()
const model = defineModel<string>()
const open = ref(false)
const mode = ref<'days' | 'months' | 'years'>('days')
const year = ref(2000)
const month = ref(0)
const display = computed(() =>
  model.value
    ? formatDateOnly(model.value, { year: '2-digit', month: '2-digit', day: '2-digit' })
    : ''
)
const months = computed(() =>
  Array.from({ length: 12 }, (_, i) =>
    new Date(2000, i, 1).toLocaleString(dateLocale(), { month: 'long' })
  )
)
const weekdays = computed(() =>
  Array.from({ length: 7 }, (_, i) =>
    new Date(2023, 0, 1 + weekStartIndex() + i).toLocaleString(dateLocale(), { weekday: 'short' })
  )
)
const offset = computed(
  () => (new Date(year.value, month.value, 1).getDay() - weekStartIndex() + 7) % 7
)
const days = computed(() =>
  Array.from({ length: new Date(year.value, month.value + 1, 0).getDate() }, (_, index) =>
    toDateOnly(new Date(year.value, month.value, index + 1))
  )
)
const firstYear = computed(() => Math.floor(year.value / 12) * 12)
const periods = computed(() =>
  Array.from({ length: 12 }, (_, i) => {
    const y = firstYear.value + i
    return mode.value === 'years'
      ? { value: y, label: String(y), active: y === year.value, enabled: intersects(y, 0, 12) }
      : {
          value: i,
          label: months.value[i]?.slice(0, 3),
          active: i === month.value,
          enabled: intersects(year.value, i, 1)
        }
  })
)

function allowed(date: string) {
  return (!props.min || date >= props.min) && (!props.max || date <= props.max)
}
function intersects(y: number, m: number, count: number) {
  const start = y * 12 + m
  return (
    start <= monthIndex(props.max, 9999 * 12 + 11) &&
    start + count > monthIndex(props.min, 1000 * 12)
  )
}
function monthIndex(value: string | undefined, fallback: number) {
  const date = value && parseDateOnly(value)
  return date ? date.getFullYear() * 12 + date.getMonth() : fallback
}
function show() {
  if (props.readonly || props.disabled || open.value) return
  let value = model.value || todayInput()
  if (props.min && value < props.min) value = props.min
  if (props.max && value > props.max) value = props.max
  const date = parseDateOnly(value) ?? new Date()
  year.value = date.getFullYear()
  month.value = date.getMonth()
  mode.value = 'days'
  open.value = true
}
function toggle(next: 'months' | 'years') {
  mode.value = mode.value === next ? 'days' : next
}
function canMove(step: number) {
  if (mode.value === 'years') return intersects(firstYear.value + step * 12, 0, 144)
  if (mode.value === 'months') return intersects(year.value + step, 0, 12)
  return intersects(year.value, month.value + step, 1)
}
function move(step: number) {
  if (mode.value === 'years') year.value += step * 12
  else if (mode.value === 'months') year.value += step
  else {
    const date = new Date(year.value, month.value + step, 1)
    year.value = date.getFullYear()
    month.value = date.getMonth()
  }
}
function choosePeriod(value: number) {
  if (mode.value === 'years') year.value = value
  else month.value = value
  mode.value = 'days'
}
function select(date: string) {
  if (date ? !allowed(date) : !props.clearable) return
  model.value = date
  open.value = false
}
</script>

<style scoped>
.app-date-field :deep(.v-field),
.app-date-field :deep(input) {
  cursor: pointer;
  user-select: none;
  caret-color: transparent;
  -webkit-tap-highlight-color: transparent;
}
.app-date-field :deep(input::selection) {
  background: transparent;
}
.app-date-field :deep(.v-field__append-inner) {
  pointer-events: none;
}
.app-date-field :deep(.v-field) {
  --v-field-padding-start: 12px;
  --v-field-padding-end: 12px;
  container-type: inline-size;
}
.app-date-field :deep(input) {
  font-size: clamp(12px, 12cqi, 16px);
}
.weekday {
  font-size: 0.8rem;
}
.calendar-grid {
  display: grid;
  grid-template-columns: repeat(7, minmax(0, 1fr));
  row-gap: 3px;
  margin-bottom: 8px;
}
.calendar-grid.periods {
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}
.calendar-grid .calendar-item {
  justify-self: center;
  width: min(100%, 40px);
  min-width: 0;
  padding: 0;
  height: auto;
  aspect-ratio: 1;
}
.calendar-grid.periods .calendar-item {
  width: 100%;
  height: 44px;
  aspect-ratio: auto;
}
</style>
