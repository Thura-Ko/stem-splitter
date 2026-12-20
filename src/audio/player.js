/**
 * Playback manager built on Web Audio API.
 *
 * Plays both stems simultaneously through independent GainNodes so the UI
 * can mute/unmute vocals and instrumental in real time with crossfades.
 */
export class StemPlayer {
  constructor(stems) {
    this.stems = stems
    this.ctx = new (window.AudioContext || window.webkitAudioContext)()
    this.duration = stems.length / stems.sampleRate

    this.gainInst = this.ctx.createGain()
    this.gainVoc = this.ctx.createGain()
    this.gainInst.connect(this.ctx.destination)
    this.gainVoc.connect(this.ctx.destination)

    this.instBuffer = this.ctx.createBuffer(2, stems.length, stems.sampleRate)
    this.instBuffer.copyToChannel(stems.instrumental.left, 0)
    this.instBuffer.copyToChannel(stems.instrumental.right, 1)
    this.vocBuffer = this.ctx.createBuffer(2, stems.length, stems.sampleRate)
    this.vocBuffer.copyToChannel(stems.vocals.left, 0)
    this.vocBuffer.copyToChannel(stems.vocals.right, 1)

    this.nodes = []
    this.startedAt = 0
    this.offset = 0 // seconds into track when stopped
    this.playing = false
    this.muteInst = false
    this.muteVoc = false

    this.onEnded = null
    this.rafId = null
  }

  get currentTime() {
    if (!this.playing) return this.offset
    return Math.min(this.duration, this.offset + (this.ctx.currentTime - this.startedAt))
  }

  async play(fromSeconds = null) {
    if (this.playing) return
    if (this.ctx.state === 'suspended') await this.ctx.resume()

    const when = fromSeconds != null ? fromSeconds : this.offset
    this.offset = Math.max(0, Math.min(this.duration, when))

    const start = this.offset
    this.startedAt = this.ctx.currentTime + 0.05
    const startOffset = start

    const mkSource = (buffer, gain) => {
      const src = this.ctx.createBufferSource()
      src.buffer = buffer
      src.connect(gain)
      src.start(this.startedAt, startOffset)
      return src
    }
    const s1 = mkSource(this.instBuffer, this.gainInst)
    const s2 = mkSource(this.vocBuffer, this.gainVoc)
    this.nodes = [s1, s2]

    s1.onended = () => {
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

  setStemMute(stem, muted) {
    if (stem === 'instrumental') this.muteInst = muted
    else this.muteVoc = muted
    const target = muted ? 0.0001 : 1
    const g = stem === 'instrumental' ? this.gainInst : this.gainVoc
    const now = this.ctx.currentTime
    g.gain.cancelScheduledValues(now)
    g.gain.setTargetAtTime(target, now, 0.03)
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
