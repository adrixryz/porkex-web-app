<template>
  <AppDialog
    :model-value="modelValue"
    :title="account ? translate('Edit account') : translate('New account')"
    :close-disabled="busy"
    :dirty="JSON.stringify(form) !== clean"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <v-form @submit.prevent="save">
      <AppFormFields>
        <AppTextField
          v-model="form.name"
          :label="translate('Name')"
          maxlength="60"
          :rules="[
            (value: unknown) => validCatalogName(value, 60) || translate(catalogNameHint),
            () => !duplicateName || 'An account with that name already exists.'
          ]"
          :readonly="account?.isMain"
        />
        <AppMoneyField
          v-model="form.openingBalance"
          autofocus
          :label="account ? translate('Current balance') : translate('Opening balance')"
          :min="0"
          :unchanged-value="account ? originalBalance : undefined"
        />
        <AppSwitch
          v-model="form.excludeFromTotalBalance"
          :label="translate('Do not include in total balance')"
        />
        <v-alert v-if="error" type="error">{{ translate(error) }}</v-alert>
        <AppButton
          type="submit"
          color="primary"
          size="large"
          class="w-100 font-weight-bold"
          :loading="busy"
          :disabled="!validCatalogName(form.name, 60) || duplicateName || !validOpeningBalance"
          >{{ account ? translate('Update') : translate('Create') }}</AppButton
        >
      </AppFormFields>
    </v-form>
  </AppDialog>
</template>
<script setup lang="ts">
import { t as translate } from '@/i18n'
import AppFormFields from '@/components/ui/AppFormFields.vue'
import AppMoneyField from '@/components/ui/AppMoneyField.vue'
import { computed, ref, watch } from 'vue'
import { validAmount } from '@/utils/validation'
import { validCatalogName, catalogNameHint, catalogNameKey } from '@/utils/catalogNames'
import type { Account } from '@/types'
import { createEditStamp } from '@/utils/editStamp'
import { api, isQueuedResponse } from '@/utils/api'
import { useUnsavedChanges } from '@/composables/useUnsavedChanges'
import { useSnackbar } from '@/composables/useSnackbar'
import { useAccounts } from '@/composables/useAccounts'
import AppDialog from './ui/AppDialog.vue'
import AppTextField from './ui/AppTextField.vue'
import AppButton from './ui/AppButton.vue'
import AppSwitch from './ui/AppSwitch.vue'
const props = defineProps<{ modelValue: boolean; account?: Account | null }>()
const emit = defineEmits<{ 'update:modelValue': [boolean]; saved: [] }>()
const form = ref({ name: '', openingBalance: '0', excludeFromTotalBalance: false }),
  clean = ref(''),
  busy = ref(false),
  error = ref('')
const { showSnack } = useSnackbar()
const { accounts, run: fetchAccounts } = useAccounts({ includeGoals: true })
const duplicateName = computed(() =>
  accounts.value.some(
    account =>
      account.id !== props.account?.id &&
      catalogNameKey(account.name) === catalogNameKey(form.value.name)
  )
)
const originalBalance = ref(0)
const balanceUnchanged = computed(
  () =>
    !!props.account &&
    /^-?\d+(?:\.\d{1,2})?$/.test(form.value.openingBalance.trim()) &&
    Number(form.value.openingBalance) === originalBalance.value
)
const validOpeningBalance = computed(
  () =>
    balanceUnchanged.value ||
    /^0(?:\.0{1,2})?$/.test(form.value.openingBalance.trim()) ||
    validAmount(form.value.openingBalance)
)
let id = ''
let editStamp = createEditStamp()
watch(
  () => props.modelValue,
  open => {
    if (open) {
      void fetchAccounts()
      originalBalance.value = props.account?.projectedBalance ?? props.account?.balance ?? 0
      id = crypto.randomUUID()
      editStamp = createEditStamp()
      form.value = {
        name: props.account?.name ?? '',
        excludeFromTotalBalance: props.account?.excludeFromTotalBalance ?? false,
        openingBalance: String(originalBalance.value)
      }
      clean.value = JSON.stringify(form.value)
      error.value = ''
    }
  }
)
useUnsavedChanges(
  () => props.modelValue && JSON.stringify(form.value) !== clean.value,
  () => busy.value
)
async function save() {
  if (
    busy.value ||
    !validCatalogName(form.value.name, 60) ||
    duplicateName.value ||
    !validOpeningBalance.value
  )
    return
  busy.value = true
  error.value = ''
  try {
    const res = await api(props.account ? `/accounts/${props.account.id}` : '/accounts', {
      method: props.account ? 'PUT' : 'POST',
      body: JSON.stringify({
        name: form.value.name,
        ...(!props.account ||
        form.value.excludeFromTotalBalance !== (props.account.excludeFromTotalBalance ?? false)
          ? { excludeFromTotalBalance: form.value.excludeFromTotalBalance }
          : {}),
        ...(props.account
          ? balanceUnchanged.value
            ? {}
            : { balance: form.value.openingBalance }
          : { openingBalance: form.value.openingBalance }),
        id,
        ...editStamp(JSON.stringify(form.value))
      })
    })
    if (!res.ok) throw new Error((await res.json()).error)
    if (!isQueuedResponse(res)) showSnack('Account saved.')
    emit('saved')
    emit('update:modelValue', false)
  } catch (e) {
    error.value = (e as Error).message
  } finally {
    busy.value = false
  }
}
</script>
