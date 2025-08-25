<template>
  <div class="q-pa-none">
    <LiveSubtitles />

    <q-page-sticky position="bottom-right" :offset="[16, 16]" style="z-index:50">
      <q-btn round color="primary" icon="ondemand_video" @click="floating = !floating">
        <q-tooltip>悬浮小窗字幕</q-tooltip>
      </q-btn>
    </q-page-sticky>

    <FloatingSubtitles v-if="floating" @close="floating=false"/>
  </div>
</template>

<script setup>
import { ref } from 'vue'
import LiveSubtitles from './LiveSubtitles.vue'
import FloatingSubtitles from './FloatingSubtitles.vue'

const floating = ref(false)
</script>
