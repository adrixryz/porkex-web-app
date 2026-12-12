<template>
  <v-btn
    icon
    :aria-label="label"
    :title="label"
    :size="size"
    :variant="variant"
    :type="type"
    :ripple="quiet ? false : undefined"
    :class="{ 'app-icon-button--quiet': quiet }"
    v-bind="$attrs"
  >
    <v-icon :icon="icon" :size="iconSize"></v-icon>
  </v-btn>
</template>

<script setup lang="ts">
withDefaults(
  defineProps<{
    icon: string
    quiet?: boolean
    iconSize?: string | number
    label: string
    size?: string | number
    variant?: 'flat' | 'text' | 'outlined' | 'tonal' | 'plain' | 'elevated'
    type?: 'button' | 'submit' | 'reset'
  }>(),
  {
    size: 'small',
    iconSize: undefined,
    variant: 'text',
    type: 'button'
  }
)
</script>

<style scoped>
.app-icon-button--quiet :deep(.v-btn__overlay) {
  display: none;
}
.app-icon-button--quiet {
  -webkit-tap-highlight-color: transparent;
}
.app-icon-button--quiet:focus-visible {
  outline: 1px solid currentColor;
  outline-offset: -2px;
}
</style>
