<script setup>
import { ref, reactive, computed, onMounted, onBeforeUnmount } from 'vue'
import Waveform from './components/Waveform.vue'
import { checkBackend, separateWithBackend, extractAudioFromVideo, encodeWithBackend, fetchYoutube } from './audio/backend.js'
import { splitStems, encodeWav, mixStems, peakEnvelope } from './audio/engine.js'
import { StemPlayer } from './audio/player.js'

// ---------- stem definitions (screenshot order & colors) ----------
const STEM_DEFS = [
  { key: 'vocals', label: 'Vocals', color: '#ff6b6b' },
  { key: 'bass', label: 'Bass', color: '#9a82ff' },
  { key: 'piano', label: 'Piano', color: '#4dd0e1' },
  { key: 'other', label: 'Violin/Str/Other', color: '#3fd180' },
  { key: 'guitar', label: 'Guitar', color: '#e8b64c' },
  { key: 'drums', label: 'Drums', color: '#9aa0b4' },
]

// ---------- backend health ----------
const backend = ref(null) // health json or null
const backendOnline = computed(() => !!backend.value)

async function refreshHealth() {
  backend.value = await checkBackend()
}

// ---------- file / output / format ----------
const audioFile = ref(null) // { file, name }
const audioName = computed(() => audioFile.value?.name ?? '')
const audioInput = ref(null)

const outputFolderText = ref('/Users/mymac/Music/StemSplitter')
const outputHandle = ref(null) // FileSystemDirectoryHandle
const folderSupported = typeof window !== 'undefined' && !!window.showDirectoryPicker

function onAudioPicked(e) {
  const f = e.target.files?.[0]
  if (f) audioFile.value = { file: f, name: f.name }
  e.target.value = ''
}
function onDropAudio(ev) {
  const f = ev.dataTransfer?.files?.[0]
  if (f) audioFile.value = { file: f, name: f.name }
}

async function pickOutputFolder() {
  if (!folderSupported) return
  try {
    outputHandle.value = await window.showDirectoryPicker({ mode: 'readwrite' })
    outputFolderText.value = outputHandle.value.name
  } catch {
    /* user cancelled */
  }
}

const format = ref('float32') // 'float32' | 'pcm16' | 'mp3' | 'flac' | 'ogg' | 'm4a'
// WAV formats are encoded in the browser; the rest are transcoded by the
// backend with ffmpeg (falls back to 16-bit WAV when the backend is offline).
const WAV_FORMATS = ['float32', 'pcm16']
const FORMAT_EXT = { float32: 'wav', pcm16: 'wav', mp3: 'mp3', flac: 'flac', ogg: 'ogg', m4a: 'm4a' }
const FORMAT_NAME = {
  float32: 'WAV (32-bit float)',
  pcm16: 'WAV (16-bit)',
  mp3: 'MP3 (320 kbps)',
  flac: 'FLAC (lossless)',
  ogg: 'OGG (Opus 256 kbps)',
  m4a: 'M4A (AAC 320 kbps)',
}

// ---------- video / youtube ----------
const videoFile = ref(null)
const videoInput = ref(null)
const extracting = ref(false)

function onVideoPicked(e) {
  const f = e.target.files?.[0]
  if (f) videoFile.value = { file: f, name: f.name }
  e.target.value = ''
}

async function extractAudio() {
  if (!videoFile.value || extracting.value) return
  extracting.value = true
  status.value = 'Extracting audio from video…'
  clearError()
  try {
    const { channels, sampleRate } = await extractAudioFromVideo(videoFile.value.file)
    const blob = encodeWav(sampleRate, channels.left, channels.right, 'pcm16')
    const name = videoFile.value.name.replace(/\.[^.]+$/, '') + ' (extracted audio).wav'
    audioFile.value = { file: new File([blob], name, { type: 'audio/wav' }), name }
    status.value = 'Audio extracted — ready to separate'
  } catch (err) {
    error.value = err.message
    status.value = ''
  } finally {
    extracting.value = false
  }
}

const youtubeUrl = ref('')
const fetchingYoutube = ref(false)

async function fetchYoutubeTrack() {
  const url = youtubeUrl.value.trim()
  if (!url || fetchingYoutube.value) return
  fetchingYoutube.value = true
  status.value = 'Fetching audio from YouTube… (can take a minute)'
  clearError()
  try {
    const { channels, sampleRate, filename } = await fetchYoutube(url)
    const blob = encodeWav(sampleRate, channels.left, channels.right, 'pcm16')
    audioFile.value = { file: new File([blob], filename, { type: 'audio/wav' }), name: filename }
    status.value = 'Audio fetched from YouTube — ready to separate'
  } catch (err) {
    error.value = err.message
    status.value = ''
  } finally {
    fetchingYoutube.value = false
  }
}

// ---------- stem selection ----------
const selected = reactive(Object.fromEntries(STEM_DEFS.map((s) => [s.key, true])))
function toggleStem(key) {
  selected[key] = !selected[key]
}

// ---------- results / stems ----------
const stems = ref(null) // { [key]: { left, right, sampleRate } }
const peaks = ref({}) // { [key]: Float32Array }
const usedFallback = ref(false)
const progress = ref(0) // 0..1 during separation
const playing = ref(false)
const currentTime = ref(0)
const duration = ref(0)

const selectedKeys = computed(() => STEM_DEFS.filter((s) => selected[s.key]).map((s) => s.key))
const resultStems = computed(() => (stems.value ? STEM_DEFS.filter((s) => stems.value[s.key]) : []))

// ---------- mixer ----------
const gains = reactive(Object.fromEntries(STEM_DEFS.map((s) => [s.key, 1])))
const inMix = reactive(Object.fromEntries(STEM_DEFS.map((s) => [s.key, true])))
function onGainInput(key, value) {
  const v = Number(value)
  gains[key] = v
  if (player) player.setGain(key, v)
}

// ---------- separation ----------
const separating = ref(false)
const status = ref('')
const error = ref('')
function clearError() {
  error.value = ''
}

let player = null

async function separate() {
  if (!audioFile.value || separating.value) return
  clearError()
  separating.value = true
  progress.value = 0.05
  status.value = backendOnline.value
    ? 'Separating stems with AI… this can take a few minutes on CPU.'
    : 'AI backend offline — using instant separation…'

  destroyPlayer()
  stems.value = null
  peaks.value = {}
  usedFallback.value = false

  try {
    const buf = await audioFile.value.file.arrayBuffer()

    if (backendOnline.value) {
      const result = await separateWithBackend(audioFile.value.file)
      progress.value = 0.9
      const mapped = {}
      for (const def of STEM_DEFS) {
        const s = result.stems[def.key]
        if (s) mapped[def.key] = { ...s, sampleRate: result.sampleRate }
      }
      if (Object.keys(mapped).length === 0) {
        throw new Error('Backend returned no usable stems.')
      }
      stems.value = mapped
    } else {
      // Instant fallback: phase cancellation.
      const { decodeAudio } = await import('./audio/engine.js')
      const audioBuffer = await decodeAudio(buf)
      const result = splitStems(audioBuffer)
      progress.value = 0.9
      const mapped = { vocals: { ...result.vocals, sampleRate: result.sampleRate } }
      // Put instrumental energy into the instrument chips the user selected.
      const instKeys = selectedKeys.value.filter((k) => k !== 'vocals')
      if (instKeys.length > 0) {
        const share = { ...result.instrumental, sampleRate: result.sampleRate }
        for (const k of instKeys) mapped[k] = { left: share.left.slice(), right: share.right.slice(), sampleRate: share.sampleRate }
      }
      stems.value = mapped
      usedFallback.value = true
    }

    for (const [key, s] of Object.entries(stems.value)) {
      peaks.value[key] = peakEnvelope(s)
    }

    buildPlayer()
    progress.value = 1
    status.value = usedFallback.value
      ? 'Done (instant mode — start the AI backend for full 6-stem separation).'
      : `Done — ${Object.keys(stems.value).length} stems ready.`
  } catch (err) {
    error.value = err.message
    status.value = ''
  } finally {
    separating.value = false
    setTimeout(() => {
      if (!playing.value) status.value = status.value // keep final message
    }, 0)
  }
}

function buildPlayer() {
  if (!stems.value) return
  const map = {}
  for (const [key, s] of Object.entries(stems.value)) {
    map[key] = { ...s, sampleRate: s.sampleRate ?? 44100 }
  }
  player = new StemPlayer(map, gains)
  duration.value = player.duration
  currentTime.value = 0
  player.onTime = (t) => {
    currentTime.value = t
  }
  player.onEnded = () => {
    playing.value = false
  }
}

function destroyPlayer() {
  if (player) {
    player.destroy()
    player = null
  }
  playing.value = false
  currentTime.value = 0
  duration.value = 0
}

// ---------- playback ----------
async function playStem(key) {
  if (!player) return
  if (playing.value) {
    player.pause()
    playing.value = false
    return
  }
  await player.play(null, key ? [key] : null)
  playing.value = true
}
function playAll() {
  playStem(null)
}

function onSeek(ratio) {
  if (!player) return
  player.seek(ratio * duration.value)
}

// ---------- saving ----------
function stemFilename(label) {
  const base = audioName.value.replace(/\.[^.]+$/, '') || 'track'
  return `${base} - ${label}.${FORMAT_EXT[format.value]}`
}

async function stemBlob(stemChannels) {
  const sr = stemChannels.sampleRate ?? 44100
  const subtype = format.value === 'float32' ? 'float32' : 'pcm16'
  const wav = encodeWav(sr, stemChannels.left, stemChannels.right, subtype)
  if (WAV_FORMATS.includes(format.value)) return wav
  try {
    // Non-WAV: always hand ffmpeg a 16-bit WAV as the input.
    const pcm = subtype === 'pcm16' ? wav : encodeWav(sr, stemChannels.left, stemChannels.right, 'pcm16')
    return await encodeWithBackend(pcm, format.value)
  } catch (err) {
    status.value = `⚠️ ${FORMAT_NAME[format.value]} needs the AI backend (${err.message}) — saved as 16-bit WAV instead`
    return encodeWav(sr, stemChannels.left, stemChannels.right, 'pcm16')
  }
}

async function saveBlob(blob, filename) {
  if (outputHandle.value) {
    try {
      const handle = await outputHandle.value.getFileHandle(filename, { create: true })
      const writable = await handle.createWritable()
      await writable.write(blob)
      await writable.close()
      status.value = `Saved ${filename}`
      return
    } catch {
      /* fall through to download */
    }
  }
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 4000)
  status.value = folderSupported
    ? `Downloaded ${filename} (pick an output folder to save directly)`
    : `Downloaded ${filename}`
}

async function saveStem(def) {
  const s = stems.value?.[def.key]
  if (!s) return
  await saveBlob(await stemBlob(s), stemFilename(def.label))
}

async function exportMix() {
  if (!stems.value) return
  clearError()
  const active = Object.entries(stems.value).filter(([key]) => inMix[key] && gains[key] > 0.01)
  if (active.length === 0) {
    error.value = 'No stems selected for the mix — tick at least one track and keep its fader above 0.'
    return
  }
  status.value = 'Exporting mix…'
  // Apply each stem's fader level before summing so the export matches what
  // the live mixer sounds like (mixStems itself ignores gains).
  const scaled = active.map(([key, s]) => {
    const g = gains[key]
    return {
      left: s.left.map((v) => v * g),
      right: s.right.map((v) => v * g),
      sampleRate: s.sampleRate ?? 44100,
    }
  })
  const mixed = mixStems(scaled)
  if (!mixed) return
  await saveBlob(await stemBlob(mixed), `${audioName.value.replace(/\.[^.]+$/, '') || 'track'} - Mix.${FORMAT_EXT[format.value]}`)
}

function openFolder() {
  if (folderSupported) {
    pickOutputFolder()
  } else {
    status.value = 'Folder picking is not supported in this browser — files download instead.'
  }
}

// ---------- lifecycle ----------
onMounted(() => {
  refreshHealth()
})
onBeforeUnmount(() => {
  destroyPlayer()
})
</script>

<template>
  <div class="app">
    <header class="header">
      <div>
        <h1>Thura's Stem Splitter</h1>
        <p class="tagline">AI stem removal</p>
      </div>
      <div class="grow" />
      <span class="status-pill">
        <span class="dot" :class="backendOnline ? 'on' : 'off'" />
        {{ backendOnline ? '6-source Demucs · runs offline' : 'AI backend offline' }}
      </span>
    </header>

    <!-- AUDIO FILE -->
    <div class="section" @dragover.prevent @drop.prevent="onDropAudio">
      <div class="section-label">Audio file</div>
      <div class="field-row">
        <input ref="audioInput" type="file" accept="audio/*" hidden @change="onAudioPicked" />
        <input
          class="field-input"
          type="text"
          readonly
          :value="audioName || 'Choose or drop an audio file…'"
          @click="audioInput.click()"
        />
        <button class="btn" @click="audioInput.click()">Browse…</button>
      </div>
    </div>

    <!-- OUTPUT FOLDER / FORMAT -->
    <div class="section">
      <div class="field-row">
        <span class="field-label">Output folder</span>
        <input class="field-input" type="text" v-model="outputFolderText" />
        <button class="btn" @click="pickOutputFolder">Browse…</button>
      </div>
      <div class="field-row">
        <span class="field-label">Format</span>
        <select class="field-input" v-model="format">
          <option v-for="(name, key) in FORMAT_NAME" :key="key" :value="key">{{ name }}</option>
        </select>
      </div>
      <p v-if="!folderSupported" class="tip">
        This browser can't pick folders — stems will download to your Downloads folder instead.
      </p>
    </div>

    <!-- VIDEO / YOUTUBE -->
    <div class="section">
      <div class="section-label">
        Video / YouTube
        <span class="hint">get the song's audio to separate</span>
      </div>
      <div class="field-row">
        <input
          class="field-input"
          type="text"
          placeholder="Paste a YouTube or YouTube Music link…"
          v-model="youtubeUrl"
          @keyup.enter="fetchYoutubeTrack"
        />
        <button class="btn btn-primary" :disabled="!youtubeUrl || fetchingYoutube || !backendOnline" @click="fetchYoutubeTrack">
          {{ fetchingYoutube ? 'Fetching…' : 'Fetch Audio' }}
        </button>
      </div>
      <div class="field-row" style="margin-top: 8px">
        <input ref="videoInput" type="file" accept="video/*,.mp4,.mkv,.mov,.webm,.avi,.flv" hidden @change="onVideoPicked" />
        <button class="btn" @click="videoInput.click()">🎬 Video file…</button>
        <span v-if="videoFile" class="hint" style="font-size: 13px; color: var(--text-dim)">{{ videoFile.name }}</span>
        <div class="grow" />
        <button class="btn btn-primary" :disabled="!videoFile || extracting || !backendOnline" @click="extractAudio">
          {{ extracting ? 'Extracting…' : '⬇ Extract Audio' }}
        </button>
      </div>
      <p class="tip" style="text-align: left; margin-top: 8px">
        Paste a YouTube link and hit <b>Fetch Audio</b> (needs internet), or pick a local video file to extract its audio.
      </p>
    </div>

    <!-- STEMS TO EXTRACT -->
    <div class="section">
      <div class="section-label">Stems to extract</div>
      <div class="stem-grid">
        <button
          v-for="def in STEM_DEFS"
          :key="def.key"
          class="stem-chip"
          :class="{ active: selected[def.key] }"
          :style="selected[def.key] ? { borderColor: def.color } : {}"
          @click="toggleStem(def.key)"
        >
          <span class="dot" :style="{ background: selected[def.key] ? def.color : '#444' }" />
          {{ def.label }}
        </button>
      </div>
    </div>

    <!-- SEPARATE -->
    <div class="field-row" style="justify-content: space-between">
      <button class="btn btn-primary" :disabled="!audioFile || separating" @click="separate">
        {{ separating ? 'Separating…' : '✂ Separate Stems' }}
      </button>
      <button class="btn" @click="openFolder">Open folder</button>
    </div>

    <div v-if="error" class="error-banner" style="margin-top: 14px">{{ error }}</div>

    <div v-if="separating || progress > 0" class="progress-wrap">
      <div class="status-pill" style="margin-bottom: 8px">
        <span v-if="separating" class="dot on" />
        {{ status }}
      </div>
      <div class="progress-bar"><div :style="{ width: `${progress * 100}%` }" /></div>
    </div>

    <!-- MIXER -->
    <div class="section" v-if="stems">
      <div class="section-label">
        Stem mixer
        <span class="hint">tick the tracks you want, set levels, then mix into one file</span>
        <div class="grow" />
        <button class="btn btn-primary btn-small" @click="exportMix">🎚 Mix &amp; Export</button>
      </div>
      <div v-for="def in STEM_DEFS.filter((d) => stems[d.key])" :key="def.key" class="fader-row">
        <label class="mix-toggle">
          <input type="checkbox" v-model="inMix[def.key]" />
          <span class="fader-name" :style="{ color: def.color }">
            <span class="dot" :style="{ background: def.color }" />
            {{ def.label }}
          </span>
        </label>
        <input
          type="range"
          min="0"
          max="1"
          step="0.01"
          :value="gains[def.key]"
          @input="onGainInput(def.key, $event.target.value)"
        />
        <span class="fader-val">{{ Math.round(gains[def.key] * 100) }}%</span>
      </div>
    </div>

    <!-- RESULTS -->
    <div class="section" v-if="stems">
      <div class="section-label">
        Results
        <span class="hint">or tap ▶ on any stems to hear them together</span>
        <div class="grow" />
        <button class="btn btn-primary btn-small" @click="playAll">
          {{ playing ? '⏸ Pause' : '▶ Play All' }}
        </button>
      </div>
      <p v-if="usedFallback" class="tip" style="text-align: left; margin-bottom: 12px">
        Instant mode: instrument energy was mapped into the selected instrument stems. Start the AI backend
        (<code>server/app.py</code>) for true 6-stem separation.
      </p>
      <div v-for="def in resultStems" :key="def.key" class="result-row">
        <span class="result-name" :style="{ color: def.color }">
          <span class="dot" :style="{ background: def.color }" />
          {{ def.label }}
        </span>
        <div class="result-wave">
          <Waveform
            :peaks="peaks[def.key]"
            :progress="duration ? currentTime / duration : 0"
            :color="def.color"
            bg="rgba(255,255,255,0.12)"
            @seek="onSeek"
          />
        </div>
        <div class="result-actions">
          <button class="btn btn-small" @click="saveStem(def)">Save</button>
          <button class="btn btn-small" :style="{ color: def.color }" @click="playStem(def.key)">▶</button>
        </div>
      </div>
    </div>

    <div v-else-if="!audioFile" class="processing">
      Pick an audio file (or extract audio from a video), choose your stems, and hit <b>Separate Stems</b>.
    </div>
  </div>
</template>
