#!/usr/bin/env bash
# Helper: build the self-contained backend sidecar binary (stem-splitter-backend).
# Run from the repo root. Output: native/backend-dist/stem-splitter-backend
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PY="$ROOT/server/.venv/bin/python"
FFMPEG="${FFMPEG_BIN:-$(command -v ffmpeg || true)}"
MODEL_ID="adefossez/HTDemucs-6s"
OUT="$ROOT/native/backend-dist"

if [ ! -x "$PY" ]; then
  echo "venv python not found at $PY — create it first" >&2
  exit 1
fi

echo "==> installing pyinstaller + huggingface_hub"
"$PY" -m pip install -q pyinstaller huggingface_hub

if [ -z "$FFMPEG" ]; then
  echo "==> downloading static ffmpeg into native/backend-tools" >&2
  mkdir -p "$ROOT/native/backend-tools"
  URL="https://evermeet.cx/ffmpeg/getrelease/ffmpeg/zip"
  curl -L -o "$ROOT/native/backend-tools/ffmpeg.zip" "$URL"
  unzip -o "$ROOT/native/backend-tools/ffmpeg.zip" -d "$ROOT/native/backend-tools"
  FFMPEG="$ROOT/native/backend-tools/ffmpeg"
fi
echo "==> using ffmpeg: $FFMPEG"

echo "==> downloading demucs model weights ($MODEL_ID) into native/backend-dist/models"
mkdir -p "$OUT/models"
HF_HOME="$OUT/models" "$PY" - <<PYEOF
from huggingface_hub import snapshot_download
snapshot_download("$MODEL_ID", local_dir="$OUT/models/snapshot")
print("model cached")
PYEOF

echo "==> running pyinstaller (this takes a while)"
"$PY" -m PyInstaller \
  --noconfirm --clean --onedir \
  --name stem-splitter-backend \
  --distpath "$OUT" \
  --workpath /tmp/pysb-work \
  --specpath /tmp \
  --add-data "$ROOT/server/app.py:." \
  --collect-all demucs \
  --collect-all uvicorn \
  --collect-submodules huggingface_hub \
  --hidden-import yt_dlp \
  --hidden-import yt_dlp.extractor.common \
  --hidden-import soundfile \
  --exclude-module matplotlib \
  --exclude-module tkinter \
  "$ROOT/server/sidecar.py"

echo "==> copying ffmpeg + model files next to the binary"
cp "$FFMPEG" "$OUT/stem-splitter-backend/"
chmod +x "$OUT/stem-splitter-backend/ffmpeg"
# demucs looks up 'models--<ns>--<name>' style HF cache layout under HF_HOME
mkdir -p "$OUT/stem-splitter-backend/models/hub"
if [ -d "$OUT/models/snapshot" ]; then
  # convert a plain snapshot dir into a hub-style cache layout
  NS="${MODEL_ID%%/*}"
  NAME="${MODEL_ID##*/}"
  DEST="$OUT/stem-splitter-backend/models/hub/models--${NS}--${NAME}"
  mkdir -p "$DEST/snapshots"
  cp -R "$OUT/models/snapshot" "$DEST/snapshots/"
  HASH="$(ls "$DEST/snapshots" | head -1)"
  mkdir -p "$DEST/refs"
  echo "$HASH" > "$DEST/refs/main"
fi

echo "==> done: $OUT/stem-splitter-backend"
du -sh "$OUT/stem-splitter-backend"
