<template>
  <AppIconButton
    :icon="mdiClockOutline"
    quiet
    :label="translate('Transactions pending sync')"
    :size="20"
    :icon-size="14"
    color="on-surface-variant"
    @click="syncCenterOpen = true"
  />
</template>

<script setup lang="ts">
import { mdiClockOutline } from '@mdi/js'
import { t as translate } from '@/i18n'
import { syncCenterOpen } from '@/composables/useSyncCenter'
import AppIconButton from './ui/AppIconButton.vue'
</script>
