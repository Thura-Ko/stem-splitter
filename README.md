# 🎚️ Stem Splitter

A Vue 3 + Vite app that removes vocals from songs — entirely in your browser.

## How it works

Vocals in most commercial mixes are panned dead-center. The app computes a
windowed correlation between the left and right channels:

- **Vocals** → the center/mono (mid) component, weighted by how correlated
  L and R are in each time window.
- **Instrumental** → the stereo-difference (side) component plus the
  correlation-gated remainder, preserving bass and wide stereo content.

Both stems are then playable in sync with real-time mute (gain crossfades),
waveform seek, and 16-bit WAV export. No audio ever leaves your machine.

## Run

```bash
npm install
npm run dev
```

## Build

```bash
npm run build
npm run preview
```

## Supported formats

MP3, WAV, OGG, FLAC, M4A (stereo files only — mono audio has no phase
information to separate on).
