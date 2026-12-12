<template>
  <v-select v-readonly-input v-bind="$attrs">
    <template v-for="(_, name) in $slots" #[name]="slotProps">
      <slot :name="name" v-bind="slotProps || {}"></slot>
    </template>
  </v-select>
</template>

<script setup lang="ts">
import type { ObjectDirective } from 'vue'

// VSelect uses an input for focus and keyboard navigation. Set the native
// attribute without enabling Vuetify's read-only mode, which disables the menu.
function preventTextEntry(element: HTMLElement) {
  const input = element.querySelector<HTMLInputElement>('input:not([type="hidden"])')
  if (input) input.readOnly = true
}
const vReadonlyInput: ObjectDirective<HTMLElement> = {
  mounted: preventTextEntry,
  updated: preventTextEntry
}

defineOptions({ inheritAttrs: false })
</script>
