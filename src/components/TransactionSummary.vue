<template>
  <div
    class="summary-row"
    :class="{
      'summary-row--compact-spacing': compactSpacing,
      'summary-row--align-comments': alignComments
    }"
  >
    <v-avatar :color="transaction.category?.color || '#777777'" variant="tonal" size="36"
      ><v-icon :icon="transaction.type === 'Income' ? mdiCashPlus : mdiCashMinus"
    /></v-avatar>
    <div class="summary-meta">
      <div class="text-white text-body-2" :class="{ 'text-truncate': !compactSpacing }">
        {{ transaction.category?.name || translate('Category') }}
        <span class="text-caption text-medium-emphasis">
          · {{ transaction.account?.name || 'Main' }}</span
        >
      </div>
      <div class="summary-date text-caption">
        <span>{{
          formatDateOnly(transaction.date, { month: 'numeric', day: 'numeric', year: '2-digit' })
        }}</span
        ><TagChips
          :tags="transaction.tags"
          compact
          :selectable="selectableTags"
          :selected-tag-id="selectedTagId"
          @select="emit('selectTag', $event)"
        />
      </div>
    </div>
    <div class="summary-comment text-caption" :title="comment">
      <span v-if="transaction.recurringId || $slots.status" class="summary-comment-status">
        <AppIconButton
          v-if="transaction.recurringId"
          :icon="mdiRepeat"
          quiet
          :size="20"
          :icon-size="14"
          color="on-surface-variant"
          :to="{ name: 'recurring' }"
          :label="translate('View recurring rules')"
        />
        <slot name="status" />
      </span>
      <span v-if="comment" class="summary-comment-text">{{ comment }}</span>
    </div>
    <div
      class="summary-amount"
      :class="transaction.type === 'Income' ? 'text-success' : 'text-error'"
    >
      {{
        hideAmounts
          ? '****'
          : (transaction.type === 'Income' ? '+' : '-') + cs + formatMoney(transaction.amount)
      }}<slot name="actions" />
    </div>
  </div>
</template>
<script setup lang="ts">
import { t as translate } from '@/i18n'
import { computed } from 'vue'
import { mdiCashMinus, mdiCashPlus, mdiRepeat } from '@mdi/js'
import type { Transaction } from '@/types'
import { formatDateOnly } from '@/utils/date'
import { formatMoney, useCurrencySymbol } from '@/utils/currency'
import AppIconButton from './ui/AppIconButton.vue'
import TagChips from './TagChips.vue'
const props = defineProps<{
  transaction: Transaction
  selectableTags?: boolean
  selectedTagId?: string | null
  compactSpacing?: boolean
  alignComments?: boolean
  hideAmounts?: boolean
}>()
const emit = defineEmits<{ selectTag: [id: string] }>()
const cs = useCurrencySymbol()
const comment = computed(() => props.transaction.comment ?? props.transaction.description ?? '')
</script>
<style scoped>
.summary-row {
  display: grid;
  grid-template-columns: 36px minmax(96px, 1fr) minmax(0, 1fr) max-content;
  align-items: center;
  gap: 10px;
  width: 100%;
  min-width: 0;
}
.summary-meta {
  container-type: inline-size;
  container-name: summary-meta;
  min-width: 0;
}
.summary-date {
  display: flex;
  align-items: center;
  flex-wrap: nowrap;
  gap: 4px;
  color: #bdbdbd;
}
.summary-date > span {
  white-space: nowrap;
}
.summary-comment {
  display: flex;
  align-items: flex-start;
  gap: 3px;
  min-width: 0;
  white-space: normal;
  overflow-wrap: anywhere;
}
.summary-comment-status {
  position: relative;
  flex: 0 0 22px;
  height: 1lh;
}
.summary-comment-status :deep(.v-btn) {
  position: absolute;
  inset-inline-start: 50%;
  top: 50%;
  translate: -50% -50%;
}
.summary-comment-text {
  min-width: 0;
}
.summary-amount {
  text-align: right;
  font-weight: bold;
  font-size: 13px;
  white-space: nowrap;
}
@media (max-width: 599px) {
  .summary-row {
    grid-template-columns: 32px minmax(80px, 1fr) minmax(0, 1fr) max-content;
    gap: 8px;
  }
  .summary-row :deep(.v-avatar) {
    width: 32px !important;
    height: 32px !important;
  }
  .summary-amount {
    font-size: 12px;
  }
}
@media (max-width: 359px) {
  .summary-row :deep(.v-avatar) {
    width: 28px !important;
    height: 28px !important;
  }
  .summary-row {
    grid-template-columns: 28px minmax(72px, 1fr) minmax(0, 1fr) max-content;
    gap: 6px;
  }
  .summary-amount {
    font-size: 12px;
  }
}
@media (max-width: 599px) {
  .summary-row--compact-spacing {
    grid-template-columns: 36px minmax(96px, 1fr) minmax(0, 1fr) max-content;
    gap: 6px 8px;
  }
  .summary-row--compact-spacing .summary-meta > :first-child {
    overflow-wrap: anywhere;
  }
  .summary-row--compact-spacing :deep(.v-avatar) {
    width: 36px !important;
    height: 36px !important;
  }
  .summary-row--compact-spacing .summary-amount {
    font-size: 13px;
    font-weight: 700;
    white-space: nowrap;
  }
}
@media (max-width: 359px) {
  .summary-row--compact-spacing {
    grid-template-columns: 28px minmax(60px, 1fr) minmax(0, 1fr) max-content;
    gap: 6px;
  }
  .summary-row--compact-spacing :deep(.v-avatar) {
    width: 28px !important;
    height: 28px !important;
  }
}
.summary-row--align-comments {
  grid-template-columns: 36px minmax(72px, 40%) minmax(0, 1fr) max-content;
}
@media (max-width: 599px) {
  .summary-row--align-comments {
    grid-template-columns: 36px minmax(72px, 33%) minmax(0, 1fr) max-content;
  }
}
@media (max-width: 359px) {
  .summary-row--align-comments {
    grid-template-columns: 28px minmax(60px, 29%) minmax(0, 1fr) max-content;
  }
}
</style>
