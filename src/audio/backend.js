// Client for the local demucs backend (server/app.py).

import { base64ToChannels } from './engine.js'

// In the standalone (embedded) Mac build, VITE_API_BASE points at the
// bundled sidecar backend; in dev it falls back to the local uvicorn server.
const BASE = import.meta.env.VITE_API_BASE || 'http://127.0.0.1:8010'

export async function checkBackend() {
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 2000)
  try {
    const res = await fetch(`${BASE}/api/health`, { signal: ctrl.signal })
    if (!res.ok) return null
    return await res.json()
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Separate a file with demucs on the backend (6-source htdemucs_6s).
 * Returns { sampleRate, stems: { [sourceName]: { left, right } } } with keys
 * like vocals, drums, bass, other, guitar, piano.
 * Throws Error with a user-friendly message on failure.
 */
export async function separateWithBackend(file) {
  const form = new FormData()
  form.append('file', file)

  let res
  try {
    // Long timeout: CPU separation of a full track can take several minutes.
    res = await fetch(`${BASE}/api/separate`, { method: 'POST', body: form })
  } catch {
    throw new Error('Could not reach the AI backend. Is the server running? (see README → AI mode)')
  }

  if (!res.ok) {
    throw new Error(await errorDetail(res))
  }

  const data = await res.json()
  const stems = {}
  await Promise.all(
    Object.entries(data.stems).map(async ([name, b64]) => {
      stems[name] = await base64ToChannels(b64)
    }),
  )

  return {
    sampleRate: data.sampleRate,
    model: data.model,
    stems,
  }
}

/**
 * Extract the audio track from a video file via the backend's ffmpeg endpoint.
 * Returns { sampleRate, channels: { left, right }, filename }.
 */
export async function extractAudioFromVideo(file) {
  const form = new FormData()
  form.append('file', file)

  let res
  try {
    res = await fetch(`${BASE}/api/extract-audio`, { method: 'POST', body: form })
  } catch {
    throw new Error('Could not reach the AI backend to extract audio.')
  }

  if (!res.ok) {
    throw new Error(await errorDetail(res))
  }

  const data = await res.json()
  const channels = await base64ToChannels(data.audio)
  return {
    sampleRate: data.sampleRate,
    channels,
    filename: data.filename || 'audio.wav',
  }
}

/**
 * Download a song's audio from a YouTube / YouTube Music URL via the
 * backend's yt-dlp endpoint. Returns { sampleRate, channels, filename }.
 */
export async function fetchYoutube(url) {
  const form = new FormData()
  form.append('url', url)

  let res
  try {
    // Long timeout: downloading a full song can take a while.
    res = await fetch(`${BASE}/api/youtube`, { method: 'POST', body: form })
  } catch {
    throw new Error('Could not reach the AI backend to fetch YouTube audio.')
  }

  if (!res.ok) {
    throw new Error(await errorDetail(res))
  }

  const data = await res.json()
  const channels = await base64ToChannels(data.audio)
  return {
    sampleRate: data.sampleRate,
    channels,
    filename: data.filename || 'youtube.wav',
  }
}

async function errorDetail(res) {
  let detail = `Backend error (${res.status})`
  try {
    const j = await res.json()
    if (j.detail) detail = j.detail
  } catch { /* keep default */ }
  return detail
}

/**
 * Transcode a WAV blob to mp3/flac/ogg/m4a using the backend's ffmpeg.
 * Returns a Blob with the correct MIME type.
 */
export async function encodeWithBackend(wavBlob, format) {
  const form = new FormData()
  form.append('file', wavBlob, 'audio.wav')
  form.append('format', format)

  let res
  try {
    res = await fetch(`${BASE}/api/encode?format=${encodeURIComponent(format)}`, {
      method: 'POST',
      body: form,
    })
  } catch {
    throw new Error('Backend offline — cannot convert to this format.')
  }

  if (!res.ok) {
    throw new Error(await errorDetail(res))
  }

  const data = await res.json()
  const bin = atob(data.data)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new Blob([bytes], { type: data.mime || 'application/octet-stream' })
}
