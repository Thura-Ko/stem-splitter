<script setup>
import { ref, onMounted, onBeforeUnmount } from 'vue'
import UploadZone from './components/UploadZone.vue'
import Waveform from './components/Waveform.vue'
import Transport from './components/Transport.vue'
import { decodeAudio, splitStems, encodeWav, peakEnvelope } from './audio/engine.js'
import { StemPlayer } from './audio/player.js'
import { checkBackend, separateWithBackend } from './audio/backend.js'

const file = ref(null)
const processing = ref(false)
const error = ref('')
const stems = ref(null) // { instrumental, vocals, sampleRate, length, peaks... }
const player = ref(null)
const mode = ref('fast') // 'ai' (demucs backend) | 'fast' (client-side phase cancellation)
const backend = ref(null) // null = offline, else health payload

const state = ref({
  playing: false,
  currentTime: 0,
  duration: 0,
  muteInst: false,
  muteVoc: false,
})

const ACCEPTED = ['audio/mpeg', 'audio/wav', 'audio/ogg', 'audio/flac', 'audio/mp4', 'audio/x-m4a', 'audio/aac']

async function handleFile(f) {
  error.value = ''
  if (!f) return
  if (f.size > 300 * 1024 * 1024) {
    error.value = 'File is too large (max 300 MB).'
    return
  }
  destroyPlayer()
  stems.value = null
  file.value = f
  processing.value = true

  // Let the UI paint the spinner before the heavy split.
  await new Promise((r) => setTimeout(r, 30))
  try {
    if (mode.value === 'ai') {
      const result = await separateWithBackend(f)
      stems.value = {
        instrumental: result.instrumental,
        vocals: result.vocals,
        sampleRate: result.sampleRate,
        length: result.instrumental.left.length,
        name: f.name.replace(/\.[^.]+$/, ''),
        instPeaks: peakEnvelope(result.instrumental),
        vocPeaks: peakEnvelope(result.vocals),
      }
    } else {
      const buffer = await f.arrayBuffer()
      const audio = await decodeAudio(buffer)
      if (audio.numberOfChannels < 2) {
        error.value = 'This file is mono — vocal removal needs stereo audio.'
        processing.value = false
        return
      }
      const split = splitStems(audio)
      stems.value = {
        ...split,
        name: f.name.replace(/\.[^.]+$/, ''),
        instPeaks: peakEnvelope(split.instrumental),
        vocPeaks: peakEnvelope(split.vocals),
      }
    }
  } catch (e) {
    console.error(e)
    error.value = e?.message || 'Could not decode this audio file. Try MP3, WAV, OGG or FLAC.'
  } finally {
    processing.value = false
  }
}

function setMode(m) {
  if (m === 'ai' && !backend.value) return
  mode.value = m
}

async function refreshBackend() {
  backend.value = await checkBackend()
  if (!backend.value && mode.value === 'ai') mode.value = 'fast'
}

function onTime(t) {
  state.value.currentTime = t
}

function onEnded() {
  state.value.playing = false
  state.value.currentTime = 0
}

function createPlayer() {
  destroyPlayer()
  const p = new StemPlayer(stems.value)
  p.onTime = onTime
  p.onEnded = onEnded
  p.gainInst.gain.value = state.value.muteInst ? 0.0001 : 1
  p.gainVoc.gain.value = state.value.muteVoc ? 0.0001 : 1
  player.value = p
  state.value.duration = p.duration
  return p
}

function destroyPlayer() {
  if (player.value) {
    player.value.destroy()
    player.value = null
  }
}

async function togglePlay() {
  if (!stems.value) return
  if (!player.value) createPlayer()
  const p = player.value
  if (state.value.playing) {
    p.pause()
    state.value.playing = false
  } else {
    await p.play()
    state.value.playing = true
  }
}

function seek(ratio) {
  const seconds = ratio * (state.value.duration || 0)
  if (!player.value) createPlayer()
  player.value.seek(seconds)
  state.value.currentTime = seconds
}

function toggleStem(stem) {
  const key = stem === 'inst' ? 'muteInst' : 'muteVoc'
  state.value[key] = !state.value[key]
  if (player.value) player.value.setStemMute(stem === 'inst' ? 'instrumental' : 'vocals', state.value[key])
}

function download(stem) {
  const s = stems.value
  if (!s) return
  const channels = stem === 'inst' ? s.instrumental : s.vocals
  const blob = encodeWav(s.sampleRate, channels.left, channels.right)
  const suffix = stem === 'inst' ? 'instrumental' : 'vocals'
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `${s.name} (${suffix}).wav`
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}

function reset() {
  destroyPlayer()
  stems.value = null
  file.value = null
  error.value = ''
  state.value = { playing: false, currentTime: 0, duration: 0, muteInst: false, muteVoc: false }
}

function fmt(t) {
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  return `${m}:${s.toString().padStart(2, '0')}`
}

onMounted(refreshBackend)
onBeforeUnmount(destroyPlayer)
</script>

<template>
  <div class="app">
    <header class="header">
      <div class="logo">🎚️</div>
      <div>
        <h1>Stem Splitter</h1>
        <p class="tagline">Remove vocals. Keep the music.</p>
      </div>
    </header>

    <div v-if="!stems" class="mode-toggle">
      <button
        class="mode-btn"
        :class="{ active: mode === 'ai' }"
        :disabled="!backend"
        :title="backend ? 'demucs AI separation on your local server' : 'AI server offline — start it (see README)'"
        @click="setMode('ai')"
      >
        🧠 AI (demucs)
        <span v-if="backend" class="mode-dot dot-on" />
        <span v-else class="mode-dot dot-off" />
      </button>
      <button class="mode-btn" :class="{ active: mode === 'fast' }" @click="setMode('fast')">
        ⚡ Instant
      </button>
      <button class="mode-refresh" title="Re-check AI server" @click="refreshBackend">↻</button>
    </div>

    <UploadZone v-if="!stems" :mode="mode" :backend-online="!!backend" @file="handleFile" />

    <div v-if="error" class="error-banner">⚠️ {{ error }}</div>

    <div v-if="processing" class="processing">
      <div class="spinner" />
      <p v-if="mode === 'ai'">Separating with demucs… this can take a few minutes on CPU for a full song.</p>
      <p v-else>Separating stems…</p>
    </div>

    <section v-if="stems && !processing" class="workspace">
      <div class="track-info">
        <span class="track-name">{{ stems.name }}</span>
        <button class="btn btn-ghost" @click="reset">↺ New file</button>
      </div>

      <Transport
        :playing="state.playing"
        :current-time="state.currentTime"
        :duration="state.duration"
        :time-label="fmt(state.currentTime)"
        @toggle-play="togglePlay"
        @seek="seek"
      />

      <div class="stem-card" :class="{ muted: state.muteVoc }">
        <div class="stem-header">
          <div class="stem-title">
            <span class="dot dot-voc" />
            <strong>Vocals</strong>
            <span class="badge">isolated</span>
          </div>
          <div class="stem-actions">
            <button class="btn btn-small" @click="toggleStem('voc')">
              {{ state.muteVoc ? '🔇 Unmute' : '🔊 Mute' }}
            </button>
            <button class="btn btn-small btn-primary" @click="download('voc')">⬇ WAV</button>
          </div>
        </div>
        <Waveform :peaks="stems.vocPeaks" :progress="state.duration ? state.currentTime / state.duration : 0" @seek="seek" color="var(--voc-color)" />
      </div>

      <div class="stem-card" :class="{ muted: state.muteInst }">
        <div class="stem-header">
          <div class="stem-title">
            <span class="dot dot-inst" />
            <strong>Instrumental</strong>
            <span class="badge badge-alt">vocals removed</span>
          </div>
          <div class="stem-actions">
            <button class="btn btn-small" @click="toggleStem('inst')">
              {{ state.muteInst ? '🔇 Unmute' : '🔊 Mute' }}
            </button>
            <button class="btn btn-small btn-primary" @click="download('inst')">⬇ WAV</button>
          </div>
        </div>
        <Waveform :peaks="stems.instPeaks" :progress="state.duration ? state.currentTime / state.duration : 0" @seek="seek" color="var(--inst-color)" />
      </div>

      <p class="tip">
        💡 Tip: mute a stem while playing to audition it. Quality depends on the mix — vocals panned
        dead-center separate best.
      </p>
    </section>
  </div>
</template>
