<template>
  <div v-bind="$attrs">
    <v-alert v-if="loadError" type="error" class="mb-4">{{ translate(loadError) }}</v-alert>
    <AppPageSkeleton v-if="loading && !hasLoaded" page="goals" :header="false" />
    <AppEmptyState
      v-else-if="!goals.length"
      :icon="mdiBullseyeArrow"
      :title="translate('No savings goals yet')"
      :description="translate('Create a goal to start setting money aside.')"
      padding="12"
    />
    <v-row v-else>
      <v-col
        v-for="(goal, index) in orderedGoals"
        :key="goal.id"
        :data-goal-card="goal.id"
        cols="12"
        md="6"
      >
        <AppCard class="fill-height goal-card">
          <AppCardBody>
            <AppEntityHeader
              :title="goal.name"
              :icon="mdiBullseyeArrow"
              color="primary"
              class="mb-3"
              stack-actions
              ><template #actions>
                <AppDragHandle
                  :label="translate('Reorder {0}; arrow keys move it', { 0: goal.name })"
                  :disabled="orderedGoals.length < 2"
                  @pointerdown="startDrag($event, goal.id)"
                  @keydown.up.prevent="move(index, -1)"
                  @keydown.down.prevent="move(index, 1)"
                  @keydown.left.prevent="move(index, -1)"
                  @keydown.right.prevent="move(index, 1)"
                  @keydown.esc="cancelDrag" />
                <AppIconButton
                  :icon="mdiPencilOutline"
                  :label="translate('Edit {0}', { 0: goal.name })"
                  color="primary"
                  @click="edit(goal)" />
                <AppIconButton
                  :icon="mdiDeleteOutline"
                  :label="translate('Remove {0}', { 0: goal.name })"
                  color="error"
                  @click="confirmRemove(goal)" /></template
            ></AppEntityHeader>
            <div class="d-flex flex-wrap align-baseline justify-space-between ga-2 mb-2">
              <span class="text-h6 font-weight-bold">{{ cs }}{{ formatMoney(goal.balance) }}</span>
              <span class="text-body-2 text-on-surface-variant"
                >{{ translate('of') }} {{ cs }}{{ formatMoney(goal.targetAmount || 0) }}</span
              >
            </div>
            <PendingBalance :account="goal" :show-expected="false" class="mb-2" />
            <v-progress-linear
              :model-value="Math.min(100, (goal.balance / (goal.targetAmount || 1)) * 100)"
              color="primary"
              bg-color="surface-bright"
              height="8"
              rounded
              :aria-label="translate('{0} progress', { 0: goal.name })"
            />
            <div
              class="d-flex align-center justify-space-between ga-2 mt-2 text-caption text-on-surface-variant"
            >
              <span
                >{{ cs }}{{ formatMoney(Math.max(0, (goal.targetAmount || 0) - goal.balance)) }}
                {{ translate('left') }}</span
              >
              <span>{{ Math.floor((goal.balance / (goal.targetAmount || 1)) * 100) }}%</span>
            </div>
            <div class="d-flex flex-wrap ga-2 mt-3">
              <AppActionButton
                :icon="mdiPlus"
                :disabled="
                  goal.pendingBalanceUnknown ||
                  (goal.projectedBalance ?? goal.balance) >= (goal.targetAmount || 0)
                "
                @click="fund(goal, false)"
                >{{ translate('Add funds') }}</AppActionButton
              >
              <AppActionButton
                :icon="mdiMinus"
                :disabled="goal.balance <= 0"
                @click="fund(goal, true)"
                >{{ translate('Withdraw') }}</AppActionButton
              >
            </div>
          </AppCardBody>
        </AppCard>
      </v-col>
    </v-row>
  </div>
  <AppDialog
    v-model="dialog"
    :title="editing ? translate('Edit goal') : translate('New goal')"
    :close-disabled="busy"
    :dirty="JSON.stringify(form) !== clean"
  >
    <v-form @submit.prevent="save">
      <AppFormFields>
        <AppTextField
          v-model="form.name"
          :label="translate('Name')"
          maxlength="60"
          :rules="[(value: unknown) => validCatalogName(value, 60) || translate(catalogNameHint)]"
        />
        <AppMoneyField
          v-model="form.targetAmount"
          autofocus
          :label="translate('Target amount')"
          :error-messages="
            editing && Number(form.targetAmount) < editing.balance
              ? translate('The target cannot be lower than the amount already saved.')
              : []
          "
        />
        <v-alert v-if="error" type="error">{{ translate(error) }}</v-alert>
        <AppButton
          type="submit"
          color="primary"
          size="large"
          class="w-100 font-weight-bold"
          :loading="busy"
          :disabled="
            !validCatalogName(form.name, 60) ||
            !validAmount(form.targetAmount) ||
            !!(editing && Number(form.targetAmount) < editing.balance)
          "
        >
          {{ editing ? translate('Update') : translate('Create') }}
        </AppButton>
      </AppFormFields>
    </v-form>
  </AppDialog>
  <TransferDialog
    v-model="transferOpen"
    :source-accounts="withdraw ? (selected ? [selected] : []) : activeAccounts"
    :destination-accounts="withdraw ? activeAccounts : selected ? [selected] : []"
    :source-id="withdraw ? selected?.id : undefined"
    :destination-id="withdraw ? undefined : selected?.id"
    @saved="load"
  />
  <AppConfirmDialog
    :model-value="!!deleting"
    :title="translate('Remove goal?')"
    :confirm-label="translate('Remove')"
    :loading="busy"
    :error="error"
    @update:model-value="closeRemove"
    @confirm="remove"
    >{{
      translate('Withdraw all funds first. Transfer history will remain available.')
    }}</AppConfirmDialog
  >
</template>
<script setup lang="ts">
import { t as translate } from '@/i18n'
import AppFormFields from '@/components/ui/AppFormFields.vue'
import AppPageSkeleton from '@/components/AppPageSkeleton.vue'
import AppEntityHeader from '@/components/ui/AppEntityHeader.vue'
import AppMoneyField from '@/components/ui/AppMoneyField.vue'
import { validCatalogName, catalogNameHint } from '@/utils/catalogNames'
defineOptions({ inheritAttrs: false })
import { computed, onMounted, ref, watch } from 'vue'
import { mdiPlus, mdiMinus, mdiPencilOutline, mdiDeleteOutline, mdiBullseyeArrow } from '@mdi/js'
import type { Account } from '@/types'
import { useReorderableList } from '@/composables/useReorderableList'
import AppDragHandle from './ui/AppDragHandle.vue'
import { saveAccountOrder, useAccounts } from '@/composables/useAccounts'
import { useUnsavedChanges } from '@/composables/useUnsavedChanges'
import { createEditStamp } from '@/utils/editStamp'
import { api, isQueuedResponse } from '@/utils/api'
import { validAmount } from '@/utils/validation'
import { formatMoney, useCurrencySymbol } from '@/utils/currency'
import { useSnackbar } from '@/composables/useSnackbar'
import AppCard from './ui/AppCard.vue'
import AppCardBody from './ui/AppCardBody.vue'
import AppEmptyState from './ui/AppEmptyState.vue'
import AppDialog from './ui/AppDialog.vue'
import AppConfirmDialog from './ui/AppConfirmDialog.vue'
import AppActionButton from '@/components/ui/AppActionButton.vue'
import AppButton from './ui/AppButton.vue'
import AppIconButton from './ui/AppIconButton.vue'
import AppTextField from './ui/AppTextField.vue'
import TransferDialog from './TransferDialog.vue'
import PendingBalance from './PendingBalance.vue'
const {
  accounts,
  loading,
  hasLoaded,
  run: load,
  error: loadError
} = useAccounts({ includeGoals: true })
const activeAccounts = computed(() =>
  accounts.value.filter(account => !account.isGoal && !account.archived)
)
const goals = computed(() =>
  accounts.value
    .filter(account => account.isGoal && !account.archived)
    .map(goal => ({ ...goal, balance: goal.projectedBalance ?? goal.balance }))
)
const run = load
const cs = useCurrencySymbol()
const { showSnack } = useSnackbar()
const {
  ordered: orderedGoals,
  startDrag,
  move,
  cancelDrag
} = useReorderableList({
  attribute: 'data-goal-card',
  busy: () => false,
  source: () => goals.value,
  async save(rows) {
    try {
      saveAccountOrder(
        rows.map(row => row.id),
        { goals: true }
      )
    } catch {
      showSnack('Could not save the goal order on this device.', 'error')
    }
  }
})
const dialog = ref(false),
  editing = ref<Account | null>(null),
  deleting = ref<Account | null>(null),
  selected = ref<Account | null>(null),
  withdraw = ref(false),
  transferOpen = ref(false),
  busy = ref(false),
  error = ref(''),
  clean = ref(''),
  form = ref({ name: '', targetAmount: '' })
let id = ''
let editStamp = createEditStamp()
function edit(goal: Account | null) {
  editing.value = goal
  id = crypto.randomUUID()
  editStamp = createEditStamp()
  form.value = { name: goal?.name ?? '', targetAmount: goal ? String(goal.targetAmount) : '' }
  clean.value = JSON.stringify(form.value)
  error.value = ''
  dialog.value = true
}
function newGoal() {
  edit(null)
}
defineExpose({ newGoal })
function closeRemove() {
  deleting.value = null
  error.value = ''
}
function confirmRemove(goal: Account) {
  error.value = ''
  deleting.value = goal
}
watch(dialog, open => {
  if (!open) error.value = ''
})
function fund(goal: Account, out: boolean) {
  error.value = ''
  selected.value = goal
  withdraw.value = out
  transferOpen.value = true
  void run()
}
useUnsavedChanges(
  () => dialog.value && JSON.stringify(form.value) !== clean.value,
  () => busy.value
)
async function send(path: string, method: string, body?: unknown) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const res = await api(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
    if (!res.ok) throw new Error((await res.json()).error)
    if (!isQueuedResponse(res)) showSnack('Goal saved.')
    dialog.value = false
    deleting.value = null
    if (!isQueuedResponse(res)) void load()
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
async function save() {
  if (!validCatalogName(form.value.name, 60) || !validAmount(form.value.targetAmount)) return
  await send(
    editing.value ? `/goals/${editing.value.id}` : '/goals',
    editing.value ? 'PUT' : 'POST',
    { ...form.value, id, ...editStamp(JSON.stringify(form.value)) }
  )
}
async function remove() {
  if (deleting.value) await send(`/goals/${deleting.value.id}`, 'DELETE')
}
onMounted(() => {
  void load()
})
</script>

<style scoped>
.goal-name {
  min-width: 0;
  overflow-wrap: anywhere;
}
</style>
