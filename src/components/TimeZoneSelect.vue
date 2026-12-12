<template>
  <AppSelect
    v-model="model"
    :label="t('Time zone')"
    :items="zones"
    :prepend-inner-icon="mdiEarth"
  />
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { mdiEarth } from '@mdi/js'
import { t } from '@/i18n'
import { DEFAULT_TIME_ZONE, deviceTimeZone } from '@/utils/timeZone'
import AppSelect from './ui/AppSelect.vue'

const model = defineModel<string | null>()
const zones = computed(() => {
  // Keep the account's IANA identifier even when a browser lists its alias.
  const known = Intl.supportedValuesOf?.('timeZone') ?? []
  return [
    ...new Set([
      model.value || DEFAULT_TIME_ZONE,
      deviceTimeZone(),
      DEFAULT_TIME_ZONE,
      'UTC',
      ...known
    ])
  ]
})
</script>
