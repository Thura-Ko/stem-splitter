/**
 * Stem splitter audio engine.
 *
 * Two separation paths:
 *  1. AI (preferred): demucs backend returns six named stems as WAV data.
 *  2. Instant fallback: classic stereo phase-cancellation for vocal removal
 *     (mid = vocals-ish, side = instruments-ish), used only when the local
 *     AI backend is offline.
 */

const FFT_SIZE = 4096

/**
 * Decode an ArrayBuffer to an AudioBuffer.
 */
export async function decodeAudio(arrayBuffer) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)()
  try {
    return await ctx.decodeAudioData(arrayBuffer)
  } finally {
    ctx.close()
  }
}

/** Decode base64 audio data (e.g. from the backend) into { left, right }. */
export async function base64ToChannels(b64) {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return base64BufferToChannels(bytes.buffer)
}

async function base64BufferToChannels(buffer) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)()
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

/**
 * Split an AudioBuffer into { instrumental, vocals } AudioBuffers.
 * Returns plain Float32Array channel data plus sample rate, avoiding
 * AudioBuffer construction outside a context.
 */
export function splitStems(audioBuffer) {
  const length = audioBuffer.length
  const sampleRate = audioBuffer.sampleRate
  const left = audioBuffer.getChannelData(0)
  const right = audioBuffer.getChannelData(1)

  const instL = new Float32Array(length)
  const instR = new Float32Array(length)
  const vocL = new Float32Array(length)
  const vocR = new Float32Array(length)

  // Frequency-domain correlation for smoother, less "swallowy" separation.
  // Overlap the analysis window by half for continuous weighting.
  const half = FFT_SIZE / 2
  const correlation = new Float32Array(length).fill(0.5)

  // Build correlation map: how similar are L and R locally? 1 = identical
  // (center/mono content → vocal), 0 = opposite (wide stereo → instruments).
  {
    const win = hannWindow(FFT_SIZE)
    const weight = new Float32Array(length)
    let lastCorr = 0.5

    for (let start = 0; start + FFT_SIZE <= length; start += half) {
      let powerL = 0
      let powerR = 0
      let cross = 0
      for (let i = 0; i < FFT_SIZE; i++) {
        const w = win[i]
        const a = left[start + i] * w
        const b = right[start + i] * w
        powerL += a * a
        powerR += b * b
        cross += a * b
      }
      // Normalized correlation in [-1, 1]; map to [0, 1] similarity.
      const denom = Math.sqrt(powerL * powerR) || 1
      const corr = Math.max(0, Math.min(1, (cross / denom + 1) / 2))
      lastCorr = corr

      // Overlap-add weighted accumulation.
      for (let i = 0; i < FFT_SIZE; i++) {
        correlation[start + i] += corr * win[i]
        weight[start + i] += win[i]
      }
    }

    // Normalize by accumulated window weight; uncovered tail keeps last value.
    for (let i = 0; i < length; i++) {
      correlation[i] = weight[i] > 1e-6 ? correlation[i] / weight[i] : lastCorr
    }
  }

  // Smooth correlation over ~30ms to avoid fluttering artifacts.
  const smooth = Math.max(1, Math.round(sampleRate * 0.03))
  let running = 0
  for (let i = 0; i < length; i++) {
    running += (correlation[i] - running) / smooth
    const vocalWeight = clamp(running * 2 - 0.35, 0.08, 1) // gate weak correlations
    const instWeight = 1 - vocalWeight

    const l = left[i]
    const r = right[i]
    const mid = (l + r) / 2
    const side = (l - r) / 2

    // Instruments: side signal, plus a little of the mid gated by instWeight.
    instL[i] = side + mid * instWeight * 0.4
    instR[i] = -side + mid * instWeight * 0.4
    // Vocals: center/mid content weighted by correlation.
    vocL[i] = mid * vocalWeight
    vocR[i] = mid * vocalWeight
  }

  // Edge fade for the overlapping region so seams are inaudible.
  applyEdgeFade(instL, instR, half, sampleRate)
  applyEdgeFade(vocL, vocR, half, sampleRate)

  return {
    sampleRate,
    length,
    instrumental: { left: instL, right: instR },
    vocals: { left: vocL, right: vocR },
  }
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v
}

function hannWindow(size) {
  const win = new Float32Array(size)
  for (let i = 0; i < size; i++) {
    win[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)))
  }
  return win
}

function applyEdgeFade(l, r, fadeLen, sampleRate) {
  const fade = Math.min(fadeLen, Math.round(sampleRate * 0.01))
  for (let i = 0; i < fade; i++) {
    const g = i / fade
    l[i] *= g
    r[i] *= g
  }
}

/**
 * Encode Float32 stereo channel data as a WAV blob.
 * subtype: 'pcm16' (16-bit PCM) or 'float32' (32-bit float, format tag 3).
 */
export function encodeWav(sampleRate, left, right, subtype = 'pcm16') {
  const isFloat = subtype === 'float32'
  const bytesPerSample = isFloat ? 4 : 2
  const numFrames = left.length
  const dataSize = numFrames * 2 * bytesPerSample
  const buffer = new ArrayBuffer(44 + dataSize)
  const view = new DataView(buffer)

  const writeStr = (offset, str) => {
    for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i))
  }

  writeStr(0, 'RIFF')
  view.setUint32(4, 36 + dataSize, true)
  writeStr(8, 'WAVE')
  writeStr(12, 'fmt ')
  view.setUint32(16, 16, true) // fmt chunk size
  view.setUint16(20, isFloat ? 3 : 1, true) // format: 3 = IEEE float, 1 = PCM
  view.setUint16(22, 2, true) // channels
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2 * bytesPerSample, true) // byte rate
  view.setUint16(32, 2 * bytesPerSample, true) // block align
  view.setUint16(34, bytesPerSample * 8, true) // bits per sample
  writeStr(36, 'data')
  view.setUint32(40, dataSize, true)

  let offset = 44
  for (let i = 0; i < numFrames; i++) {
    if (isFloat) {
      view.setFloat32(offset, left[i], true)
      view.setFloat32(offset + 4, right[i], true)
      offset += 8
    } else {
      view.setInt16(offset, clampSample(left[i]) * 0x7fff, true)
      view.setInt16(offset + 2, clampSample(right[i]) * 0x7fff, true)
      offset += 4
    }
  }
  return new Blob([buffer], { type: 'audio/wav' })
}

/** Mix several { left, right } stem channel objects into one summed pair. */
export function mixStems(stems) {
  if (stems.length === 0) return null
  const length = stems[0].left.length
  const sampleRate = stems[0].sampleRate ?? null
  const l = new Float32Array(length)
  const r = new Float32Array(length)
  for (const s of stems) {
    for (let i = 0; i < length; i++) {
      l[i] += s.left[i]
      r[i] += s.right[i]
    }
  }
  // Soft-clip to keep the mix inside [-1, 1] without harsh distortion.
  for (let i = 0; i < length; i++) {
    l[i] = Math.tanh(l[i] * 0.9)
    r[i] = Math.tanh(r[i] * 0.9)
  }
  return { left: l, right: r, sampleRate }
}

/**
 * Compute a downsampled peak envelope for waveform rendering.
 */
export function peakEnvelope(channels, buckets = 600) {
  const { left, right } = channels
  const per = Math.ceil(left.length / buckets) || 1
  const peaks = new Float32Array(buckets)
  for (let b = 0; b < buckets; b++) {
    const start = b * per
    const end = Math.min(start + per, left.length)
    let peak = 0
    for (let i = start; i < end; i += 4) {
      const a = Math.abs(left[i])
      const c = Math.abs(right[i])
      const m = a > c ? a : c
      if (m > peak) peak = m
    }
    peaks[b] = peak
  }
  return peaks
}

function clampSample(v) {
  return v < -1 ? -1 : v > 1 ? 1 : v
}
