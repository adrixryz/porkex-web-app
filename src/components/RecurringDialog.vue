<template>
  <AppDialog
    :model-value="modelValue"
    :title="isEditing ? translate('Edit Recurring Rule') : translate('New Recurring Rule')"
    max-width="520"
    persistent
    :close-disabled="submitting"
    :dirty="JSON.stringify(form) !== cleanForm"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <v-alert v-if="rule?.nextException" type="info" density="compact" class="mb-3">{{
      translate(
        'Changing the schedule can cancel the next-only edit. Other rule edits preserve it.'
      )
    }}</v-alert>
    <v-form @submit.prevent="submit">
      <AppFormFields>
        <AppSegmentedControl
          v-if="!isEditing"
          v-model="form.type"
          :label="translate('Rule type')"
          block
          :items="[
            { label: translate('Expense'), value: 'Expense' },
            { label: translate('Income'), value: 'Income' }
          ]"
        />

        <AppMoneyField
          v-model="form.amount"
          :step-label="isIncome ? translate('income amount') : translate('expense amount')"
          autofocus
        />

        <AppTextField
          v-model="form.description"
          :label="translate('Comment')"
          maxlength="200"
          :rules="[(value: string) => !!value?.trim() || translate('Comment is required.')]"
          hide-details="auto"
          :placeholder="isIncome ? translate('e.g. Monthly salary') : translate('e.g. Rent')"
        ></AppTextField>

        <AppSelect
          v-model="form.accountId"
          :items="activeAccounts"
          item-title="name"
          item-value="id"
          :label="translate('Account')"
        />
        <CategorySelect v-model="form.categoryId" :items="categoryOptions" />
        <TagPicker v-model="form.tagIds" />

        <v-row dense>
          <v-col cols="7">
            <AppSelect
              v-model="form.frequency"
              :items="frequencyOptions"
              item-title="title"
              item-value="value"
              :label="translate('Repeats')"
            ></AppSelect>
          </v-col>
          <v-col cols="5">
            <AppTextField
              v-model="form.interval"
              type="number"
              inputmode="numeric"
              :min="1"
              :max="MAX_INTERVAL"
              step="1"
              hide-spin-buttons
              :label="translate('Every ({0})', { 0: unitLabel(form.frequency) })"
            >
              <template #append-inner>
                <AmountStepper :label="translate('interval')" @step="stepInterval"></AmountStepper>
              </template>
            </AppTextField>
          </v-col>
        </v-row>

        <v-row dense>
          <v-col cols="6">
            <AppDateField v-model="form.startDate" :label="translate('Starts')" />
          </v-col>
          <v-col cols="6">
            <AppDateField
              v-model="form.endDate"
              :label="translate('Ends (optional)')"
              :min="form.startDate || undefined"
              clearable
            />
          </v-col>
        </v-row>

        <div v-if="startsByToday" class="text-caption text-on-surface-variant">
          {{ translate('The first transaction is scheduled for the next occurrence after today.') }}
        </div>

        <v-alert
          v-if="!categoryOptions.length && categoriesError"
          type="warning"
          variant="tonal"
          density="compact"
        >
          {{
            translate(
              'Categories could not be loaded. Connect once and they will stay available offline.'
            )
          }}
        </v-alert>

        <v-alert
          v-if="error"
          type="error"
          variant="tonal"
          density="compact"
          closable
          @click:close="error = ''"
        >
          {{ translate(error) }}
        </v-alert>

        <!-- Neutral blue like the other dialogs: the rule itself already
             says whether it is income or expense. -->
        <AppButton
          type="submit"
          color="primary"
          size="large"
          class="w-100 font-weight-bold"
          :loading="submitting"
          :disabled="!isValid"
        >
          {{ isEditing ? translate('Update') : translate('Create') }}
        </AppButton>
      </AppFormFields>
    </v-form>
  </AppDialog>
</template>

<script setup lang="ts">
import { useProjectedCategories } from '@/composables/useProjectedCatalog'
import { t as translate } from '@/i18n'
import AppFormFields from '@/components/ui/AppFormFields.vue'
import AppSegmentedControl from '@/components/ui/AppSegmentedControl.vue'
import AppMoneyField from '@/components/ui/AppMoneyField.vue'
import { useAccounts } from '@/composables/useAccounts'
import { getUser } from '@/utils/api'
import { validAmount } from '@/utils/validation'
import { ref, computed, watch } from 'vue'
import { useUnsavedChanges } from '@/composables/useUnsavedChanges'
import AmountStepper from '@/components/AmountStepper.vue'
import CategorySelect from '@/components/CategorySelect.vue'
import TagPicker from '@/components/TagPicker.vue'
import AppButton from '@/components/ui/AppButton.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import AppSelect from '@/components/ui/AppSelect.vue'
import AppTextField from '@/components/ui/AppTextField.vue'
import AppDateField from '@/components/ui/AppDateField.vue'
import { api, fetchJson, isQueuedResponse } from '@/utils/api'
import { useAsyncData } from '@/composables/useAsyncData'
import { fromDateInput, toDateInput, todayInput } from '@/utils/date'
import { rulePath, unitLabel } from '@/utils/recurring'
import type { Category, RecurringFrequency, RecurringRule, TxType } from '@/types'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    rule?: RecurringRule | null
    defaultAccountId?: string
    defaultType?: TxType
  }>(),
  {
    rule: null,
    defaultAccountId: undefined,
    defaultType: 'Expense'
  }
)

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'saved', payload: { isEditing: boolean; queued: boolean }): void
}>()

const { activeAccounts, run: fetchAccounts } = useAccounts()
const form = ref({
  accountId: '',
  type: 'Expense' as TxType,
  amount: '',
  description: '',
  tagIds: [] as string[],
  categoryId: null as number | null,
  frequency: 'MONTH' as RecurringFrequency,
  interval: '1',
  startDate: todayInput(),
  endDate: ''
})
const submitting = ref(false)
const error = ref('')
const clientId = ref('')
const cleanForm = ref('')
useUnsavedChanges(
  () => props.modelValue && JSON.stringify(form.value) !== cleanForm.value,
  () => submitting.value
)

// Same shared read cache as the transaction dialog: opening this form offline
// still shows the last known categories.
const {
  data: confirmedCategories,
  error: categoriesError,
  run: fetchCategories
} = useAsyncData<Category[]>(signal => fetchJson<Category[]>('/categories', { signal }), [], {
  cacheKey: '/categories'
})

const categories = useProjectedCategories(confirmedCategories)
const isEditing = computed(() => !!props.rule)
const isIncome = computed(() => form.value.type === 'Income')
const categoryOptions = computed(() => categories.value.filter(c => c.type === form.value.type))

const frequencyOptions = computed(() =>
  [
    { title: 'Daily', value: 'DAY' },
    { title: 'Weekly', value: 'WEEK' },
    { title: 'Monthly', value: 'MONTH' },
    { title: 'Yearly', value: 'YEAR' }
  ].map(item => ({ ...item, title: translate(item.title) }))
)

// The interval is typed, not picked: whole numbers from 1 up to the API's own
// maximum (MAX_RECURRING_INTERVAL on the backend).
const MAX_INTERVAL = 24

const startsByToday = computed(
  () => !isEditing.value && !!form.value.startDate && form.value.startDate <= todayInput()
)

const isValid = computed(() => {
  const interval = Number(form.value.interval)
  const endOk = !form.value.endDate || form.value.endDate >= form.value.startDate
  return (
    validAmount(form.value.amount) &&
    !!form.value.description.trim() &&
    Number.isInteger(interval) &&
    interval >= 1 &&
    interval <= MAX_INTERVAL &&
    !!form.value.startDate &&
    form.value.categoryId !== null &&
    activeAccounts.value.some(a => a.id === form.value.accountId) &&
    endOk
  )
})

// Switching income/expense invalidates the category that was picked. A
// programmatic reset (opening the form) must not: editing hands over a valid
// category while the list may still be loading.
let resetType = form.value.type

watch(
  () => form.value.type,
  value => {
    if (value === resetType) return
    if (!categoryOptions.value.some(c => c.id === form.value.categoryId)) {
      form.value.categoryId = null
    }
  }
)

const reset = () => {
  clientId.value = crypto.randomUUID()
  const rule = props.rule
  form.value = {
    accountId: rule
      ? (rule.accountId ?? `main-${getUser()?.id}`)
      : (props.defaultAccountId ?? `main-${getUser()?.id}`),
    type: rule?.type ?? props.defaultType,
    amount: rule ? String(rule.amount) : '',
    description: rule?.description ?? '',
    tagIds: rule?.tags?.map(tag => tag.id) ?? [],
    categoryId: rule?.categoryId ?? null,
    frequency: rule?.frequency ?? 'MONTH',
    interval: String(rule?.interval ?? 1),
    startDate: rule ? toDateInput(rule.startDate) : todayInput(),
    endDate: rule?.endDate ? toDateInput(rule.endDate) : ''
  }
  resetType = form.value.type
  cleanForm.value = JSON.stringify(form.value)
  error.value = ''
  // Always refresh, unless offline: the cached list is what shows then.
  void fetchAccounts()
  void fetchCategories()
}

// The parent sets `rule` before opening, so the form is ready by the time it shows.
watch(
  () => props.modelValue,
  open => {
    if (open) reset()
  }
)

const close = () => emit('update:modelValue', false)

const stepInterval = (delta: number) => {
  const current = Number.parseInt(form.value.interval, 10)
  const base = Number.isFinite(current) ? current : 1
  form.value.interval = String(Math.min(MAX_INTERVAL, Math.max(1, base + delta)))
}

const submit = async () => {
  if (submitting.value || !isValid.value) return
  submitting.value = true
  error.value = ''

  const url = props.rule ? rulePath(props.rule) : '/recurring'
  const method = isEditing.value ? 'PUT' : 'POST'

  try {
    const res = await api(url, {
      method,
      body: JSON.stringify({
        ...(!isEditing.value ? { clientId: clientId.value } : {}),
        effectiveDay: todayInput(),
        type: form.value.type,
        amount: Number(form.value.amount),
        description: form.value.description.trim(),
        tagIds: form.value.tagIds,
        accountId: form.value.accountId,
        categoryId: form.value.categoryId,
        frequency: form.value.frequency,
        interval: Number(form.value.interval),
        startDate: fromDateInput(form.value.startDate),
        endDate: form.value.endDate ? fromDateInput(form.value.endDate) : null
      })
    })

    if (res.ok) {
      emit('saved', { isEditing: isEditing.value, queued: isQueuedResponse(res) })
      close()
    } else {
      const data = await res.json().catch(() => null)
      error.value = data?.error || 'Could not save the rule.'
    }
  } catch (e) {
    console.error(e)
    error.value = e instanceof Error ? e.message : 'Could not save the change.'
  } finally {
    submitting.value = false
  }
}
</script>
