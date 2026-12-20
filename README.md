# 🎚️ Stem Splitter

A Vue 3 + Vite app that removes vocals from songs. Two modes:

| Mode | Engine | Where it runs | Speed |
| --- | --- | --- | --- |
| ⚡ Instant | Phase cancellation (L/R correlation) | In the browser | Instant |
| 🧠 AI (demucs) | [Demucs](https://github.com/adefossez/demucs) `htdemucs` model | Local Python server | Minutes per song (CPU) |

The app probes the AI backend on load; if it's offline the AI toggle is
disabled and everything falls back to Instant mode.

## How Instant mode works

Vocals in most commercial mixes are panned dead-center. The app computes a
windowed correlation between the left and right channels:

- **Vocals** → the center/mono (mid) component, weighted by how correlated
  L and R are in each time window.
- **Instrumental** → the stereo-difference (side) component plus the
  correlation-gated remainder, preserving bass and wide stereo content.

Both stems are playable in sync with real-time mute (gain crossfades),
waveform seek, and 16-bit WAV export. No audio ever leaves your machine —
in AI mode the file is only sent to a server on `127.0.0.1`.

## Frontend

```bash
npm install
npm run dev      # http://localhost:5173
npm run build
npm run preview
```

## AI backend (optional)

Requires Python ≥ 3.10 and `ffmpeg`/`ffprobe` on `PATH`.

```bash
cd server
python -m venv .venv
./.venv/bin/pip install -r requirements.txt
./.venv/bin/python -m uvicorn app:app --host 127.0.0.1 --port 8010
```

- `GET  /api/health` → model status
- `POST /api/separate` → multipart upload; returns vocals + instrumental as base64 WAV

The first run downloads the `htdemucs` weights (~80 MB) to `~/.cache/torch`.
Separation runs on CPU and is serialized (one job at a time). The server
listens on port **8010** — port 8000 is taken by another local app here.

### This machine's setup

Both services run via launchd so they survive reboots:

- `com.stemsplitter.dev` — Vite dev server at <http://localhost:5199/>
- `com.stemsplitter.server` — demucs backend at `127.0.0.1:8010`, launched
  through `~/.stem-split-server.sh` (that script also puts Homebrew's
  `ffmpeg` on `PATH`, which launchd's minimal environment lacks).

Restart the backend after editing `server/app.py`:

```bash
launchctl remove com.stemsplitter.server
launchctl load ~/Library/LaunchAgents/com.stemsplitter.server.plist
tail -f /tmp/stem-splitter-server.log
```

## Supported formats

MP3, WAV, OGG, FLAC, M4A. Instant mode needs stereo files (mono audio has no
phase information to separate on); AI mode handles mono too.

## YouTube fetch

Paste any YouTube URL (watch, youtu.be, Shorts, music.youtube.com) into the
**Video / YouTube** field and hit **Fetch Audio**. The backend endpoint
`POST /api/youtube` downloads the best audio stream with
[yt-dlp](https://github.com/yt-dlp/yt-dlp) and re-encodes it to a 44.1 kHz
stereo WAV via ffmpeg, so the result can be sent straight to stem separation.

Install the dependency once:

```bash
server/.venv/bin/pip install yt-dlp
```

Only the YouTube domains are accepted (allow-list validated server-side);
playlists are ignored (`--no-playlist`).

## Standalone Mac app (Tauri)

The `native/` directory contains a [Tauri 2](https://tauri.app) wrapper that
packages the Vue frontend into a native macOS `.app`. Tauri uses the system
WKWebView instead of bundling Chromium, and the release profile enables
`lto`, `opt-level = "s"`, `strip` and `panic = "abort"`.

### Fully self-contained build (backend embedded)

The Python/demucs backend is bundled *inside* the .app as a PyInstaller
sidecar binary (ffmpeg + HTDemucs-6s weights included). On launch the Rust
shell auto-spawns the sidecar on `127.0.0.1:8010` and terminates it (plus
any orphaned copies from previous runs) when the app quits — no Python,
venv, or launchd service needed on the target machine.

```bash
# 1. Build the PyInstaller sidecar (~612 MB, first run downloads the model)
./native/build_backend.sh

# 2. Build the frontend, Rust shell, and bundle
export PATH=$HOME/.homebrew/bin:$PATH
npm run build
cargo build --release --manifest-path native/Cargo.toml
cd native && npx tauri bundle --bundles app
# → native/target/release/bundle/macos/Stem Splitter.app  (~1.1 GB)
```

The app is unsigned: on first launch, right-click → Open to get past
Gatekeeper.

**Trade-off:** the .app is ~1.1 GB because torch + the demucs model travel
with it. If you prefer a tiny shell that talks to a separately running
backend, skip step 1 and run the FastAPI server yourself
(`server/.venv/bin/uvicorn app:app --port 8010`); the app reuses a backend
already listening on that port instead of spawning its own sidecar.
