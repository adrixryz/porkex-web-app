<template>
  <div class="app-entity-grid"><slot /></div>
</template>

<style scoped>
.app-entity-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, max(280px, (100% - 48px) / 3)), 1fr));
  gap: 24px;
  align-items: start;
}
</style>
