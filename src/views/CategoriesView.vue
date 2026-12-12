<template>
  <AppPage>
    <!-- LOADING SKELETON -->
    <AppPageSkeleton v-if="loading && !hasLoaded" page="categories" />
    <template v-else>
      <AppPageHeader
        :title="translate('Categories')"
        :subtitle="translate('Organize your income and expenses.')"
      >
        <template #actions>
          <AppButton color="primary" :prepend-icon="mdiPlus" @click="openDialog()">
            {{ translate('New Category') }}
          </AppButton>
        </template>
      </AppPageHeader>

      <v-row class="mb-4">
        <v-col cols="12" class="d-flex flex-wrap align-center ga-4">
          <AppSegmentedControl
            v-model="filterType"
            :label="translate('Filter by type')"
            :disabled="reordering || dragging !== null"
            :items="[
              { label: translate('Expense'), value: 'Expense' },
              { label: translate('Income'), value: 'Income' }
            ]"
          />
        </v-col>
      </v-row>

      <div
        :ref="
          element => {
            list = element as HTMLElement
          }
        "
      >
        <AppEntityGrid v-if="filteredCategories.length">
          <div v-for="cat in filteredCategories" :key="cat.id" :data-category-id="cat.id">
            <AppCard class="cat-card fill-height">
              <AppCardBody>
                <AppEntityHeader
                  :title="cat.name"
                  stack-actions
                  :icon="mdiTagOutline"
                  :color="cat.color ?? undefined"
                  ><template #subtitle
                    ><div class="d-flex align-center ga-2 mt-1">
                      <v-chip
                        size="x-small"
                        :color="cat.type === 'Income' ? 'success' : 'error'"
                        variant="tonal"
                      >
                        {{ cat.type === 'Income' ? translate('Income') : translate('Expense') }}
                      </v-chip>
                    </div></template
                  ><template #actions
                    ><AppDragHandle
                      :label="translate('Reorder {0}; arrow keys move it', { 0: cat.name })"
                      :disabled="reordering"
                      @pointerdown="startDrag($event, cat.id)"
                      @keydown.up.prevent="move(filteredCategories.indexOf(cat), -1)"
                      @keydown.down.prevent="move(filteredCategories.indexOf(cat), 1)"
                      @keydown.left.prevent="move(filteredCategories.indexOf(cat), -1)"
                      @keydown.right.prevent="move(filteredCategories.indexOf(cat), 1)"
                      @keydown.esc="cancelDrag" />
                    <AppIconButton
                      :icon="mdiPencilOutline"
                      :label="translate('Edit {0}', { 0: cat.name })"
                      color="primary"
                      @click="editCat(cat)" />
                    <AppIconButton
                      :icon="mdiDeleteOutline"
                      :label="translate('Delete {0}', { 0: cat.name })"
                      color="error"
                      @click="confirmDelete(cat)" /></template
                ></AppEntityHeader>
              </AppCardBody>
            </AppCard>
          </div>
        </AppEntityGrid>
        <AppEmptyState
          v-else
          :icon="mdiShapePlusOutline"
          :title="translate('No {0} categories yet', { 0: translate(filterLabel) })"
          :description="
            translate('Create one to start organizing your {0}.', {
              0: translate(filterLabel === 'income' ? 'earnings' : 'spending')
            })
          "
          padding="12"
        >
          <template #actions>
            <AppButton color="primary" :prepend-icon="mdiPlus" @click="openDialog()">
              {{ translate('New') }} {{ filterLabel }} {{ translate('category') }}
            </AppButton>
          </template>
        </AppEmptyState>
      </div>
    </template>

    <!-- CREATE/EDIT DIALOG -->
    <AppDialog
      v-model="dialog"
      :title="isEditing ? translate('Edit Category') : translate('New Category')"
      :close-disabled="submitting"
      :dirty="JSON.stringify(catForm) !== cleanForm"
      max-width="440"
      persistent
    >
      <v-form @submit.prevent="submitCat">
        <AppFormFields>
          <AppTextField
            v-model="catForm.name"
            :rules="[(value: unknown) => validCatalogName(value, 60) || translate(catalogNameHint)]"
            :label="translate('Name')"
            maxlength="60"
          ></AppTextField>
          <AppSelect
            v-model="catForm.type"
            :items="transactionTypeOptions.map(item => ({ ...item, title: translate(item.title) }))"
            :label="translate('Type')"
          ></AppSelect>
          <div>
            <div class="text-body-2 text-on-surface-variant mb-2">{{ translate('Color') }}</div>
            <div
              class="d-flex flex-wrap ga-2"
              role="radiogroup"
              :aria-label="translate('Category color')"
            >
              <v-avatar
                v-for="c in colorOptions"
                :key="c"
                :color="c"
                size="36"
                class="cursor-pointer"
                role="radio"
                tabindex="0"
                :aria-checked="catForm.color === c"
                :aria-label="translate('Color {0}', { 0: c })"
                :style="
                  catForm.color === c ? 'outline: 3px solid #0070f3; outline-offset: 2px;' : ''
                "
                @click="catForm.color = c"
                @keydown.enter.prevent="catForm.color = c"
                @keydown.space.prevent="catForm.color = c"
              >
                <v-icon
                  v-if="catForm.color === c"
                  :icon="mdiCheck"
                  color="white"
                  size="18"
                ></v-icon>
              </v-avatar>
            </div>
          </div>
          <AppButton
            type="submit"
            color="primary"
            size="large"
            class="w-100 font-weight-bold"
            :loading="submitting"
            :disabled="!catForm.name.trim() || !catForm.type"
          >
            {{ isEditing ? translate('Update') : translate('Create') }}
          </AppButton>
        </AppFormFields>
      </v-form>
    </AppDialog>

    <!-- DELETE CONFIRM DIALOG -->
    <AppConfirmDialog
      v-model="deleteDialog"
      :title="deleteTitle"
      :confirm-label="needsReassignment ? translate('Move & Delete') : translate('Delete')"
      :loading="deleting"
      :error="deleteError"
      :confirm-disabled="!canDelete"
      :cancel-disabled="deleting"
      persistent
      max-width="420"
      @confirm="doDelete"
      @cancel="closeDelete"
    >
      <template #icon>
        <v-avatar :color="deletingCat?.color ?? undefined" size="56" class="mb-4">
          <v-icon :icon="mdiTagOutline" color="white" size="28"></v-icon>
        </v-avatar>
      </template>
      <AppFormFields :gap="16">
        <p v-if="needsReassignment">
          {{
            translate(
              deletingCat?.allTimeCount === 1
                ? 'It has {0} movement in total. Choose which category takes it, or cancel to keep the category.'
                : 'It has {0} movements in total. Choose which category takes them, or cancel to keep the category.',
              { 0: deletingCat?.allTimeCount ?? 0 }
            )
          }}
        </p>
        <p v-else>{{ translate('This action cannot be undone.') }}</p>
        <p>
          {{
            needsReassignment
              ? translate('Linked favorites will use the replacement category.')
              : translate('Favorites using this category will also be removed.')
          }}
        </p>
        <p v-if="(deletingCat?.budgetCount ?? 0) > 0" class="text-warning">
          {{
            translate(
              deletingCat?.budgetCount === 1
                ? 'Its {0} budget will be deleted with it.'
                : 'Its {0} budgets will be deleted with it.',
              { 0: deletingCat?.budgetCount }
            )
          }}
        </p>
        <p v-if="(deletingCat?.recurringCount ?? 0) > 0" class="text-warning">
          {{
            translate(
              deletingCat?.recurringCount === 1
                ? 'Its {0} recurring rule will be deleted with it.'
                : 'Its {0} recurring rules will be deleted with it.',
              { 0: deletingCat?.recurringCount }
            )
          }}
        </p>
        <CategorySelect
          v-if="needsReassignment"
          v-model="reassignTo"
          :items="reassignOptions"
          :label="translate('Move transactions to')"
          density="comfortable"
          rounded="xl"
          hide-details
          class="text-left"
          @update:model-value="deleteError = ''"
        ></CategorySelect>
      </AppFormFields>
    </AppConfirmDialog>
  </AppPage>
</template>

<script setup lang="ts">
import { useProjectedCategories } from '@/composables/useProjectedCatalog'
import { pendingActivity } from '@/composables/usePendingActivity'
import { categoryReferences, localCategoryId } from '@/utils/categoryDependencies'
import { discardPending } from '@/utils/outbox'
import { t as translate } from '@/i18n'
import CategorySelect from '@/components/CategorySelect.vue'
import AppDragHandle from '@/components/ui/AppDragHandle.vue'
import { useCategoryOrder } from '@/composables/useCategoryOrder'
import { useReorderableList } from '@/composables/useReorderableList'
import AppFormFields from '@/components/ui/AppFormFields.vue'
import AppCardBody from '@/components/ui/AppCardBody.vue'
import AppPageSkeleton from '@/components/AppPageSkeleton.vue'
import AppEntityGrid from '@/components/ui/AppEntityGrid.vue'
import AppEntityHeader from '@/components/ui/AppEntityHeader.vue'
import AppSegmentedControl from '@/components/ui/AppSegmentedControl.vue'
import { validCatalogName, catalogNameHint } from '@/utils/catalogNames'
import { transactionTypeOptions } from '@/utils/transactionTypes'
import { useUnsavedChanges } from '@/composables/useUnsavedChanges'
import { notifyMutation } from '@/utils/mutationFeedback'
import { ref, onMounted, computed, watch } from 'vue'
import { useSnackbar } from '@/composables/useSnackbar'
import AppButton from '@/components/ui/AppButton.vue'
import AppCard from '@/components/ui/AppCard.vue'
import AppConfirmDialog from '@/components/ui/AppConfirmDialog.vue'
import AppDialog from '@/components/ui/AppDialog.vue'
import AppEmptyState from '@/components/ui/AppEmptyState.vue'
import AppIconButton from '@/components/ui/AppIconButton.vue'
import AppPage from '@/components/ui/AppPage.vue'
import AppPageHeader from '@/components/ui/AppPageHeader.vue'
import AppSelect from '@/components/ui/AppSelect.vue'
import AppTextField from '@/components/ui/AppTextField.vue'
import { api, fetchJson, isQueuedResponse } from '@/utils/api'
import { useAsyncData } from '@/composables/useAsyncData'
import type { Category } from '@/types'
import {
  mdiCheck,
  mdiDeleteOutline,
  mdiPencilOutline,
  mdiPlus,
  mdiShapePlusOutline,
  mdiTagOutline
} from '@mdi/js'

const dialog = ref(false)
const isEditing = ref(false)
const editingId = ref<number | null>(null)
const submitting = ref(false)
const filterType = ref('Expense')
const filterLabel = computed(() => (filterType.value === 'Income' ? 'income' : 'expense'))
const catForm = ref({ name: '', type: 'Expense', color: '#EA4335' })
const clientId = ref('')
const cleanForm = ref('')
useUnsavedChanges(
  () => dialog.value && JSON.stringify(catForm.value) !== cleanForm.value,
  () => submitting.value
)

// Delete confirm
const deleteDialog = ref(false)
const deleteError = ref('')
const deletingCat = ref<Category | null>(null)
const deleteTitle = computed(() => translate('Delete "{0}"?', { 0: deletingCat.value?.name ?? '' }))
const reassignTo = ref<number | null>(null)
const deleting = ref(false)
const { showSnack } = useSnackbar()

const {
  data: confirmedCategories,
  loading,
  hasLoaded,
  error: categoriesError,
  run: fetchCategories
} = useAsyncData<Category[]>(signal => fetchJson<Category[]>('/categories', { signal }), [], {
  cacheKey: '/categories'
})

const categories = useProjectedCategories(confirmedCategories)
// The delete dialog can open from the local list before a refresh finishes.
watch(categories, items => {
  if (!deletingCat.value || deleting.value || deleteError.value) return
  const current = items.find(item => item.id === deletingCat.value?.id)
  if (current) deletingCat.value = current
})
const colorOptions = [
  '#EA4335',
  '#FBBC04',
  '#34A853',
  '#4285F4',
  '#A142F4',
  '#E8710A',
  '#5F6368',
  '#F28B82',
  '#81C995',
  '#A8C7FA',
  '#D7AEFB',
  '#FDCFE8',
  '#78909C',
  '#FF7043',
  '#00ACC1',
  '#00897B',
  '#7CB342',
  '#C0CA33',
  '#FDD835',
  '#FFB74D',
  '#EC407A',
  '#D81B60',
  '#AB47BC',
  '#7E57C2',
  '#5C6BC0',
  '#29B6F6',
  '#A1887F'
]

const categoryOrder = useCategoryOrder(() => categories.value)
const reordering = ref(false)
const {
  ordered: filteredCategories,
  list,
  dragging,
  startDrag,
  cancelDrag,
  move
} = useReorderableList({
  source: () => categoryOrder.value.filter(category => category.type === filterType.value),
  busy: () => reordering.value,
  attribute: 'data-category-id',
  save: async items => {
    reordering.value = true
    try {
      const response = await api('/categories/order', {
        method: 'PUT',
        body: JSON.stringify({ ids: items.map(category => category.id) })
      })
      if (!response.ok)
        throw new Error((await response.json()).error || 'Could not save category order.')
      if (!isQueuedResponse(response)) await loadCategories()
      notifyMutation(isQueuedResponse(response), 'Category order updated.')
    } catch (error) {
      showSnack(error instanceof Error ? error.message : 'Could not save category order.', 'error')
    } finally {
      reordering.value = false
    }
  }
})
useUnsavedChanges(
  () => false,
  () => reordering.value || dragging.value !== null
)

const reassignOptions = computed(() =>
  categoryOrder.value.filter(
    c => c.id > 0 && c.type === deletingCat.value?.type && c.id !== deletingCat.value?.id
  )
)

// Deletion checks all history even though cards only show catalogue details.
const needsReassignment = computed(() => (deletingCat.value?.allTimeCount ?? 0) > 0)

const canDelete = computed(() => !needsReassignment.value || reassignTo.value !== null)

const loadCategories = async () => {
  await fetchCategories()
  if (categoriesError.value) showSnack(categoriesError.value, 'error')
}

const openDialog = () => {
  clientId.value = crypto.randomUUID()
  isEditing.value = false
  editingId.value = null
  catForm.value = { name: '', type: filterType.value, color: '#EA4335' }
  cleanForm.value = JSON.stringify(catForm.value)
  dialog.value = true
}

const editCat = (cat: Category) => {
  isEditing.value = true
  editingId.value = cat.id
  catForm.value = { name: cat.name, type: cat.type, color: cat.color || '#EA4335' }
  cleanForm.value = JSON.stringify(catForm.value)
  dialog.value = true
}

const submitCat = async () => {
  submitting.value = true
  const url = isEditing.value ? `/categories/${editingId.value}` : '/categories'
  const method = isEditing.value ? 'PUT' : 'POST'
  try {
    const editedId = editingId.value
    if (
      editedId !== null &&
      editedId < 0 &&
      categories.value.find(c => c.id === editedId)?.type !== catForm.value.type &&
      pendingActivity.value.some(
        op =>
          op.path !== '/categories/order' &&
          !op.path.startsWith('/categories/') &&
          categoryReferences(op).includes(editedId)
      )
    )
      throw new Error('Move or discard the changes using this category before changing its type.')
    const res = await api(url, {
      method,
      body: JSON.stringify({
        ...catForm.value,
        name: catForm.value.name.trim().normalize('NFC'),
        ...(!isEditing.value ? { clientId: clientId.value } : {})
      })
    })
    if (res.ok) {
      dialog.value = false
      notifyMutation(
        isQueuedResponse(res),
        isEditing.value ? 'Category updated!' : 'Category created!'
      )
    } else {
      const data = await res.json().catch(() => null)
      showSnack(data?.error || 'Failed', 'error')
    }
  } catch (e) {
    console.error(e)
    showSnack(e instanceof Error ? e.message : 'Could not save the change.', 'error')
  }
  submitting.value = false
}

const confirmDelete = (cat: Category) => {
  deleteError.value = ''
  deletingCat.value = cat
  reassignTo.value = null
  deleteDialog.value = true
}

const closeDelete = () => {
  deleteError.value = ''
  deleteDialog.value = false
  deletingCat.value = null
  reassignTo.value = null
}

const doDelete = async () => {
  if (!deletingCat.value) return
  deleting.value = true
  deleteError.value = ''
  const query = reassignTo.value !== null ? `?reassignTo=${reassignTo.value}` : ''
  try {
    const id = deletingCat.value.id
    if (id < 0) {
      const creation = pendingActivity.value.find(
        item =>
          item.path === '/categories' && item.method === 'POST' && localCategoryId(item.id) === id
      )
      if (creation && !creation.attempts && creation.outcome !== 'unknown') {
        await discardPending(creation.id, true)
        closeDelete()
        return
      }
    }
    const res = await api(`/categories/${deletingCat.value.id}${query}`, { method: 'DELETE' })
    if (res.ok) {
      const data = await res.json().catch(() => null)
      const moved = data?.moved ?? 0
      notifyMutation(
        isQueuedResponse(res),
        moved > 0
          ? `Category deleted, ${moved} movement${moved === 1 ? '' : 's'} moved.`
          : 'Category deleted!'
      )
      closeDelete()
    } else {
      const data = await res.json().catch(() => null)
      // The catalogue may have changed since loading. Ask for a fresh target.
      if (data?.needsReassignment) {
        deletingCat.value = { ...deletingCat.value, allTimeCount: data.transactionCount ?? 0 }
        reassignTo.value = null
        deleteError.value = 'Pick where those transactions should go.'
      } else {
        deleteError.value = data?.error || 'Could not delete the category.'
      }
    }
  } catch (e) {
    console.error(e)
    deleteError.value = e instanceof Error ? e.message : 'Could not delete the category.'
  }
  deleting.value = false
}

onMounted(loadCategories)
</script>

<style scoped>
.cursor-pointer {
  cursor: pointer;
}
.cat-card {
  transition:
    transform 0.15s ease,
    box-shadow 0.15s ease;
}
.cat-card:hover {
  transform: translateY(-2px);
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.3) !important;
}
</style>
