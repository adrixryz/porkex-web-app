<template>
  <div class="d-inline-flex flex-nowrap align-center">
    <AppIconButton
      :icon="mdiPencilOutline"
      :label="translate('Edit {0}', { 0: transaction.description || transaction.category?.name })"
      :size="32"
      color="primary"
      @click="pendingAction = { id: operationId, action: 'edit' }"
    />
    <MovementShortcutsMenu
      :size="32"
      @duplicate="copy(false)"
      @favorite="copy(true)"
      @delete="pendingAction = { id: operationId, action: 'delete' }"
    />
  </div>
  <TransactionDialog
    v-if="draft"
    v-model="open"
    :draft="draft"
    :type="transaction.type"
    :favorite-mode="favorite"
  />
</template>

<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { mdiPencilOutline } from '@mdi/js'
import { t as translate } from '@/i18n'
import { pendingAction } from '@/composables/useSyncCenter'
import type { MovementDraft, Transaction } from '@/types'
import { movementDraft } from '@/utils/movementDraft'
import AppIconButton from './ui/AppIconButton.vue'
import MovementShortcutsMenu from './MovementShortcutsMenu.vue'
import TransactionDialog from './TransactionDialog.vue'

const props = defineProps<{ transaction: Transaction; operationId: string }>()
const draft = ref<MovementDraft>()
const open = ref(false)
const favorite = ref(false)
async function copy(asFavorite: boolean) {
  draft.value = movementDraft(props.transaction)
  favorite.value = asFavorite
  await nextTick()
  open.value = true
}
</script>
