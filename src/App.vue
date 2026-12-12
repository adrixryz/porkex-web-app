<template>
  <v-app>
    <UpdateNotice />
    <UndoNotice />
    <AppSnackbar />
    <SyncCenter />
    <div v-if="route.name === 'login'" class="fill-height">
      <router-view v-slot="{ Component }">
        <transition name="fade" mode="out-in">
          <component :is="Component" />
        </transition>
      </router-view>
    </div>

    <template v-else>
      <!-- APP BAR -->
      <v-app-bar color="background" elevation="0" border="b">
        <v-app-bar-nav-icon
          :aria-label="translate('Toggle navigation')"
          @click="handleNavIconClick"
        ></v-app-bar-nav-icon>
        <div class="app-bar-brand d-flex align-center justify-center">
          <img
            src="/porkex-logo.svg"
            alt="Porkex logo"
            width="26"
            height="26"
            class="brand-logo mr-2"
          />
          <span class="text-h6 font-weight-medium text-on-surface">Porkex</span>
        </div>
        <template #append
          ><v-badge
            :content="localPendingCount"
            :model-value="localPendingCount > 0 || needsAttention"
            :dot="!localPendingCount"
            :color="needsAttention ? 'error' : 'warning'"
            class="mr-4"
            ><AppIconButton
              :icon="mdiSync"
              :label="translate('Pending Changes')"
              @click="syncCenterOpen = true" /></v-badge
        ></template>
      </v-app-bar>

      <!-- NAVIGATION DRAWER -->
      <v-navigation-drawer
        v-model="drawer"
        :rail="!mobile && rail"
        :permanent="!mobile"
        color="background"
        border="e"
      >
        <div class="pa-2"></div>

        <v-list density="compact" nav class="px-2">
          <v-list-item
            v-for="item in navItems"
            :key="item.route"
            :prepend-icon="item.icon"
            :title="translate(item.title)"
            :to="item.route"
            :active="route.path === item.route"
            color="primary"
            class="mb-1 app-navigation-item"
          ></v-list-item>
        </v-list>

        <template v-slot:append>
          <v-list density="compact" nav class="px-2 border-t border-outline-variant pt-2">
            <v-list-item
              :prepend-icon="mdiAccountCircleOutline"
              :title="userName"
              to="/settings"
              :active="route.path === '/settings'"
              color="primary"
              class="mb-1 app-navigation-item"
            ></v-list-item>
          </v-list>
        </template>
      </v-navigation-drawer>

      <!-- MAIN CONTENT -->
      <v-main class="bg-background">
        <router-view v-slot="{ Component }">
          <!-- No mode="out-in": it makes Vue wait for the leaving view to finish
               before mounting the incoming one, which added the full transition
               duration to every navigation before its data could even be
               requested. Both views now overlap for the 120ms of the fade. -->
          <transition name="fade-slide">
            <component :is="Component" />
          </transition>
        </router-view>
      </v-main>
    </template>
  </v-app>
</template>

<script setup lang="ts">
import { t as translate } from '@/i18n'
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useAccounts } from '@/composables/useAccounts'
import UpdateNotice from '@/components/UpdateNotice.vue'
import SyncCenter from '@/components/SyncCenter.vue'
import AppIconButton from '@/components/ui/AppIconButton.vue'
import { localPendingCount, syncCenterOpen } from '@/composables/useSyncCenter'
import UndoNotice from '@/components/UndoNotice.vue'
import AppSnackbar from '@/components/ui/AppSnackbar.vue'
import { useRoute } from 'vue-router'
import { useDisplay } from 'vuetify'
import { firstBlockedMutation, lastFlushError } from '@/utils/outbox'
import { getUser, USER_CHANGE_EVENT, recurringState } from '@/utils/api'
import { startRecovery } from '@/utils/recovery'
import type { User } from '@/types'
import {
  mdiSync,
  mdiAccountCircleOutline,
  mdiChartBar,
  mdiPiggyBankOutline,
  mdiRepeat,
  mdiTagOutline,
  mdiSwapHorizontal,
  mdiWalletOutline,
  mdiBullseyeArrow,
  mdiViewDashboardOutline
} from '@mdi/js'

const needsAttention = computed(
  () =>
    !!firstBlockedMutation.value ||
    recurringState.value === 'blocked' ||
    (!localPendingCount.value && !!lastFlushError.value)
)
const route = useRoute()
const { mobile } = useDisplay()
const drawer = ref(!mobile.value)
const rail = ref(true)
let stopRecovery: (() => void) | undefined

const handleNavIconClick = () => {
  if (mobile.value) {
    drawer.value = !drawer.value
  } else {
    rail.value = !rail.value
  }
}

// getUser() reads localStorage (not reactive): keep a reactive copy
// in sync on every navigation and on changes (login/logout/profile).
const currentUser = ref<User | null>(null)
const { run: preloadAccounts } = useAccounts()
watch(
  () => currentUser.value?.id,
  id => {
    if (id) void preloadAccounts()
  }
)

const refreshUser = () => {
  currentUser.value = getUser()
}

const onUserChange = () => refreshUser()

// Anything the outbox still holds from a previous outage goes out now, and
// again whenever the device reports it has a connection back.
onMounted(() => {
  refreshUser()
  window.addEventListener(USER_CHANGE_EVENT, onUserChange)
  window.addEventListener('storage', onUserChange)
  stopRecovery = startRecovery()
})

onUnmounted(() => {
  window.removeEventListener(USER_CHANGE_EVENT, onUserChange)
  window.removeEventListener('storage', onUserChange)
  stopRecovery?.()
})

watch(
  () => route.path,
  () => refreshUser()
)

const userName = computed(() => currentUser.value?.name || translate('User'))

const navItems = [
  { title: 'Dashboard', icon: mdiViewDashboardOutline, route: '/' },
  { title: 'Transactions', icon: mdiSwapHorizontal, route: '/transactions' },
  { title: 'Accounts', icon: mdiWalletOutline, route: '/accounts' },
  { title: 'Categories', icon: mdiTagOutline, route: '/categories' },
  { title: 'Goals', icon: mdiBullseyeArrow, route: '/goals' },
  { title: 'Budgets', icon: mdiPiggyBankOutline, route: '/budgets' },
  { title: 'Recurring', icon: mdiRepeat, route: '/recurring' },
  { title: 'Analytics', icon: mdiChartBar, route: '/analytics' }
]
</script>
