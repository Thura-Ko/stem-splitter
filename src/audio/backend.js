// Client for the local demucs backend (server/app.py).

const BASE = 'http://127.0.0.1:8010'

/** Decode a base64-encoded 16-bit WAV into { left, right } Float32 channels. */
async function base64ToChannels(b64, AudioCtx) {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  const buffer = bytes.buffer
  const ctx = new AudioCtx()
  try {
    const decoded = await ctx.decodeAudioData(buffer)
    const channels = []
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      channels.push(decoded.getChannelData(c).slice())
    }
    if (channels.length === 1) channels.push(channels[0])
    return { left: channels[0], right: channels[1] }
  } finally {
    ctx.close()
  }
}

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
 * Separate a file with demucs on the backend.
 * Returns { instrumental: {left, right}, vocals: {left, right}, sampleRate }.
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
    let detail = `Backend error (${res.status})`
    try {
      const j = await res.json()
      if (j.detail) detail = j.detail
    } catch { /* keep default */ }
    throw new Error(detail)
  }

  const data = await res.json()
  const AudioCtx = window.AudioContext || window.webkitAudioContext
  const [vocals, instrumental] = await Promise.all([
    base64ToChannels(data.stems.vocals, AudioCtx),
    base64ToChannels(data.stems.instrumental, AudioCtx),
  ])

  return {
    sampleRate: data.sampleRate,
    vocals,
    instrumental,
  }
}
