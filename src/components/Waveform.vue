<script setup>
import { ref, onMounted, onBeforeUnmount, watch } from 'vue'

const props = defineProps({
  peaks: { type: Float32Array, required: true },
  progress: { type: Number, default: 0 },
  color: { type: String, default: 'var(--accent)' },
  bg: { type: String, default: 'rgba(255,255,255,0.14)' },
})
const emit = defineEmits(['seek'])

const canvas = ref(null)
let observer = null

function draw() {
  const c = canvas.value
  if (!c) return
  const dpr = window.devicePixelRatio || 1
  const w = c.clientWidth
  const h = c.clientHeight
  if (c.width !== w * dpr || c.height !== h * dpr) {
    c.width = w * dpr
    c.height = h * dpr
  }
  const ctx = c.getContext('2d')
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
  ctx.clearRect(0, 0, w, h)

  const peaks = props.peaks
  const n = peaks.length
  const barW = w / n
  const progressX = props.progress * w

  for (let i = 0; i < n; i++) {
    const x = i * barW
    const amp = Math.max(0.02, peaks[i])
    const barH = amp * (h - 8)
    const y = (h - barH) / 2
    const played = x < progressX
    ctx.fillStyle = played ? props.color : props.bg
    ctx.fillRect(x, y, Math.max(1, barW - 1), barH)
  }
}

function onClick(e) {
  const rect = canvas.value.getBoundingClientRect()
  emit('seek', Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width)))
}

onMounted(() => {
  draw()
  observer = new ResizeObserver(draw)
  observer.observe(canvas.value)
})
watch(() => [props.peaks, props.progress], draw)
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <canvas ref="canvas" class="waveform" @click="onClick" />
</template>

<style scoped>
.waveform {
  width: 100%;
  height: 84px;
  display: block;
  cursor: pointer;
}
</style>
