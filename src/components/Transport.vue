<script setup>
import { ref } from 'vue'

const props = defineProps({
  playing: Boolean,
  currentTime: Number,
  duration: Number,
  timeLabel: String,
})
const emit = defineEmits(['toggle-play', 'seek'])

const bar = ref(null)

function seekFromEvent(e) {
  const rect = bar.value.getBoundingClientRect()
  const ratio = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width))
  emit('seek', ratio)
}
</script>

<template>
  <div class="transport">
    <button class="play-btn" @click="emit('toggle-play')">
      <svg v-if="!playing" viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>
      <svg v-else viewBox="0 0 24 24" width="26" height="26"><path fill="currentColor" d="M6 5h4v14H6zM14 5h4v14h-4z"/></svg>
    </button>
    <div class="scrubber" ref="bar" @pointerdown="seekFromEvent">
      <div class="scrubber-fill" :style="{ width: duration ? (currentTime / duration) * 100 + '%' : '0%' }" />
    </div>
    <span class="time">{{ timeLabel }} / {{ Math.floor(duration / 60) }}:{{ String(Math.floor(duration % 60)).padStart(2, '0') }}</span>
  </div>
</template>

<style scoped>
.transport {
  display: flex;
  align-items: center;
  gap: 16px;
}
.play-btn {
  width: 52px;
  height: 52px;
  border-radius: 50%;
  border: none;
  background: var(--accent);
  color: #fff;
  cursor: pointer;
  display: grid;
  place-items: center;
  flex-shrink: 0;
  transition: transform 0.15s, background 0.15s;
}
.play-btn:hover {
  transform: scale(1.06);
  background: var(--accent-bright);
}
.scrubber {
  flex: 1;
  height: 8px;
  border-radius: 4px;
  background: rgba(255, 255, 255, 0.12);
  cursor: pointer;
  overflow: hidden;
}
.scrubber-fill {
  height: 100%;
  background: var(--accent);
  border-radius: 4px;
}
.time {
  font-variant-numeric: tabular-nums;
  color: var(--text-dim);
  font-size: 13px;
  flex-shrink: 0;
}
</style>
