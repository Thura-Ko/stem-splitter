/**
 * Playback manager built on Web Audio API.
 *
 * Plays any number of stems simultaneously, each through its own GainNode,
 * so the mixer can adjust per-stem volume and results rows can play a single
 * stem or all stems together ("Play All").
 *
 * stems: { [key]: { left: Float32Array, right: Float32Array, sampleRate } }
 * gains: { [key]: number } 0..1 playback volume per stem
 */
export class StemPlayer {
  constructor(stems, gains = {}) {
    const first = Object.values(stems)[0]
    if (!first) throw new Error('StemPlayer requires at least one stem')

    this.keys = Object.keys(stems)
    this.ctx = new (window.AudioContext || window.webkitAudioContext)()
    this.duration = first.left.length / first.sampleRate
    this.sampleRate = first.sampleRate

    this.gains = {}
    this.buffers = {}
    for (const key of this.keys) {
      const s = stems[key]
      this.gains[key] = this.ctx.createGain()
      this.gains[key].gain.value = gains[key] ?? 1
      this.gains[key].connect(this.ctx.destination)

      const buf = this.ctx.createBuffer(2, s.left.length, first.sampleRate)
      buf.copyToChannel(s.left, 0)
      buf.copyToChannel(s.right, 1)
      this.buffers[key] = buf
    }

    this.nodes = []
    this.startedAt = 0
    this.offset = 0 // seconds into track when stopped
    this.playing = false

    this.onTime = null
    this.onEnded = null
    this.rafId = null
  }

  get currentTime() {
    if (!this.playing) return this.offset
    return Math.min(this.duration, this.offset + (this.ctx.currentTime - this.startedAt))
  }

  /** Play all stems at once. keys: optional subset of stem keys. */
  async play(fromSeconds = null, keys = null) {
    if (this.playing) return
    if (this.ctx.state === 'suspended') await this.ctx.resume()

    const when = fromSeconds != null ? fromSeconds : this.offset
    this.offset = Math.max(0, Math.min(this.duration, when))
    const startOffset = this.offset
    this.startedAt = this.ctx.currentTime + 0.05

    const useKeys = keys ?? this.keys
    this.nodes = useKeys.map((key) => {
      const src = this.ctx.createBufferSource()
      src.buffer = this.buffers[key]
      src.connect(this.gains[key])
      src.start(this.startedAt, startOffset)
      return src
    })

    this.nodes[0].onended = () => {
      // Only treat as natural end if we weren't manually stopped.
      if (this.playing && this.currentTime >= this.duration - 0.05) {
        this.stop()
        this.offset = 0
        if (this.onEnded) this.onEnded()
      }
    }

    this.playing = true
    this._tick()
  }

  pause() {
    if (!this.playing) return
    this.offset = this.currentTime
    this._teardownSources()
    this.playing = false
    this._cancelTick()
  }

  stop() {
    this._teardownSources()
    this.playing = false
    this._cancelTick()
    this.offset = 0
  }

  seek(seconds) {
    const clamped = Math.max(0, Math.min(this.duration, seconds))
    if (this.playing) {
      this._teardownSources()
      this.playing = false
      this._cancelTick()
      this.play(clamped)
    } else {
      this.offset = clamped
    }
  }

  /** Set per-stem volume (0..1). Works while playing via ramps. */
  setGain(key, value) {
    const g = this.gains[key]
    if (!g) return
    this.gains[key] = value
    const now = this.ctx.currentTime
    g.gain.cancelScheduledValues(now)
    g.gain.setTargetAtTime(Math.max(0.0001, value), now, 0.03)
  }

  _teardownSources() {
    for (const n of this.nodes) {
      try {
        n.onended = null
        n.stop()
      } catch {
        /* already stopped */
      }
    }
    this.nodes = []
  }

  _tick() {
    const update = () => {
      if (!this.playing) return
      if (this.onTime) this.onTime(this.currentTime)
      if (this.currentTime >= this.duration) {
        this.pause()
        this.offset = 0
        if (this.onEnded) this.onEnded()
        return
      }
      this.rafId = requestAnimationFrame(update)
    }
    this.rafId = requestAnimationFrame(update)
  }

  _cancelTick() {
    if (this.rafId != null) {
      cancelAnimationFrame(this.rafId)
      this.rafId = null
    }
  }

  destroy() {
    this.stop()
    this.ctx.close()
  }
}
