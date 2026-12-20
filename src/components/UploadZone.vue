<script setup>
import { ref } from 'vue'

const emit = defineEmits(['file'])
const dragging = ref(false)
const input = ref(null)

function onDrop(e) {
  dragging.value = false
  const f = e.dataTransfer.files?.[0]
  if (f) emit('file', f)
}

function onInput(e) {
  const f = e.target.files?.[0]
  if (f) emit('file', f)
}

function pick() {
  input.value?.click()
}
</script>

<template>
  <div
    class="upload-zone"
    :class="{ dragging }"
    @dragover.prevent="dragging = true"
    @dragleave="dragging = false"
    @drop.prevent="onDrop"
  >
    <div class="upload-icon">🎵</div>
    <h2>Drop a song here</h2>
    <p>or</p>
    <button class="btn btn-primary" @click="pick">Choose audio file</button>
    <p class="hint">MP3, WAV, OGG, FLAC, M4A — max 300 MB · processed locally, nothing is uploaded</p>
    <input ref="input" type="file" accept="audio/*" hidden @change="onInput" />
  </div>
</template>

<style scoped>
.upload-zone {
  border: 2px dashed var(--border);
  border-radius: 20px;
  padding: 64px 32px;
  text-align: center;
  cursor: pointer;
  transition: border-color 0.2s, background 0.2s, transform 0.2s;
  background: var(--surface);
}
.upload-zone.dragging {
  border-color: var(--accent);
  background: rgba(124, 92, 255, 0.08);
  transform: scale(1.01);
}
.upload-icon {
  font-size: 56px;
  margin-bottom: 12px;
}
.upload-zone h2 {
  margin: 0 0 4px;
  font-size: 24px;
}
.upload-zone p {
  margin: 6px 0;
  color: var(--text-dim);
}
.hint {
  font-size: 13px;
  margin-top: 18px !important;
}
</style>
