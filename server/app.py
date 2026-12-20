"""Local demucs stem-separation backend for Stem Splitter.

Run with:
    server/.venv/bin/uvicorn app:app --host 127.0.0.1 --port 8010

Endpoints:
    GET  /api/health          -> {"status": "ok", "model_loaded": bool}
    POST /api/separate        -> multipart file upload; JSON with 6 stems as WAV base64
    POST /api/extract-audio   -> multipart video upload; extracts audio track via ffmpeg
    POST /api/encode          -> WAV upload + format; transcodes via ffmpeg, returns encoded base64
"""

from __future__ import annotations

import base64
import io
import os
import shutil
import subprocess
import tempfile
import threading
from contextlib import asynccontextmanager

import numpy as np
import soundfile as sf
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

# htdemucs_6s gives six sources: drums, bass, other, guitar, piano, vocals.
# The UI's "Violin/Str/Other" chip maps to the model's "other" source.
MODEL_NAME = os.environ.get("DEMUCS_MODEL", "htdemucs_6s")
MAX_UPLOAD_BYTES = 500 * 1024 * 1024  # 500 MB (videos can be large)

state: dict = {"model": None, "loading": False}
separate_lock = threading.Lock()  # demucs is not re-entrant; serialize requests


def load_model():
    from demucs.pretrained import get_model

    state["loading"] = True
    try:
        model = get_model(MODEL_NAME)
        model.eval()
        state["model"] = model
    finally:
        state["loading"] = False


@asynccontextmanager
async def lifespan(app: FastAPI):
    threading.Thread(target=load_model, daemon=True).start()
    yield


app = FastAPI(title="Stem Splitter API", lifespan=lifespan)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://localhost:5199", "http://127.0.0.1:5173", "http://127.0.0.1:5199"],
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.get("/api/health")
def health():
    return {
        "status": "ok",
        "model": MODEL_NAME,
        "model_loaded": state["model"] is not None,
        "model_loading": state["loading"],
        "sources": getattr(state["model"], "sources", None),
    }


@app.post("/api/separate")
async def separate(file: UploadFile = File(...)):
    model = state["model"]
    if model is None:
        raise HTTPException(
            status_code=503,
            detail="Model is still loading; retry in a few seconds.",
        )

    data = await file.read()
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File exceeds 500 MB limit.")

    with tempfile.TemporaryDirectory() as tmpdir:
        in_path = os.path.join(tmpdir, "input")
        with open(in_path, "wb") as f:
            f.write(data)

        try:
            # demucs is not re-entrant; serialize requests. Decoding uses
            # demucs' AudioFile (ffmpeg-backed), separation runs on CPU.
            with separate_lock:
                from demucs.apply import apply_model
                from demucs.audio import AudioFile

                audio_file = AudioFile(in_path)
                # streams=0 -> [C, T]; the default slice(None) adds a stream
                # dim, which makes wav[None] 4-D and breaks apply_model.
                wav = audio_file.read(streams=0, samplerate=model.samplerate, channels=2)
                if wav is None or wav.shape[-1] == 0:
                    raise HTTPException(status_code=422, detail="Could not decode audio.")
                sources = apply_model(model, wav[None], progress=False, device="cpu")[0]
        except HTTPException:
            raise
        except Exception as exc:  # decode/processing failure
            raise HTTPException(status_code=422, detail=f"Could not process audio: {exc}")

        stems = {}
        sr = model.samplerate
        # Return every model source as a 16-bit WAV, keyed by source name.
        for name, arr in zip(model.sources, sources):
            audio = arr.numpy().T.astype(np.float32)  # (samples, channels)
            buf = io.BytesIO()
            sf.write(buf, audio, sr, format="WAV", subtype="PCM_16")
            stems[name] = base64.b64encode(buf.getvalue()).decode("ascii")

        return {
            "sampleRate": sr,
            "model": MODEL_NAME,
            "stems": stems,
        }


@app.post("/api/extract-audio")
async def extract_audio(file: UploadFile = File(...)):
    """Extract the audio track from an uploaded video file via ffmpeg.

    Returns the extracted audio as a base64-encoded WAV (44.1 kHz stereo).
    """
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        raise HTTPException(status_code=500, detail="ffmpeg is not available on the server.")

    data = await file.read()
    if len(data) == 0:
        raise HTTPException(status_code=422, detail="Uploaded file is empty.")
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File exceeds 500 MB limit.")

    with tempfile.TemporaryDirectory() as tmpdir:
        # demucs' AudioFile keeps a suffix to pick the right decoder; keep it.
        suffix = os.path.splitext(file.filename or "video.mp4")[1] or ".mp4"
        in_path = os.path.join(tmpdir, f"input{suffix}")
        out_path = os.path.join(tmpdir, "audio.wav")
        with open(in_path, "wb") as f:
            f.write(data)

        proc = subprocess.run(
            [
                ffmpeg, "-y", "-i", in_path,
                "-vn",                    # drop video
                "-ac", "2", "-ar", "44100",
                "-acodec", "pcm_s16le",
                out_path,
            ],
            capture_output=True,
            text=True,
            timeout=600,
        )
        if proc.returncode != 0 or not os.path.exists(out_path):
            tail = (proc.stderr or "").strip().splitlines()[-3:]
            raise HTTPException(
                status_code=422,
                detail="Could not extract audio from this file: " + " | ".join(tail),
            )

        with open(out_path, "rb") as f:
            wav_bytes = f.read()

    return {
        "sampleRate": 44100,
        "audio": base64.b64encode(wav_bytes).decode("ascii"),
        "filename": os.path.splitext(file.filename or "audio")[0] + ".wav",
    }


# ffmpeg encode presets for the UI's non-WAV output formats.
# WAV formats are encoded client-side; these need ffmpeg.
ENCODE_PRESETS = {
    "mp3": (".mp3", "audio/mpeg", ["-c:a", "libmp3lame", "-b:a", "320k"]),
    "flac": (".flac", "audio/flac", ["-c:a", "flac"]),
    "ogg": (".ogg", "audio/ogg", ["-c:a", "libopus", "-b:a", "256k"]),
    "m4a": (".m4a", "audio/mp4", ["-c:a", "aac", "-b:a", "320k"]),
}


@app.post("/api/encode")
async def encode(file: UploadFile = File(...), format: str = "mp3"):
    preset = ENCODE_PRESETS.get(format.lower())
    if preset is None:
        raise HTTPException(status_code=400, detail=f"Unsupported format: {format}")
    ext, mime, codec_args = preset

    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise HTTPException(status_code=503, detail="ffmpeg is not available on the server.")

    data = await file.read()
    if len(data) > MAX_UPLOAD_BYTES:
        raise HTTPException(status_code=413, detail="File exceeds 500 MB limit.")

    with tempfile.TemporaryDirectory() as tmpdir:
        in_path = os.path.join(tmpdir, f"input.wav")
        with open(in_path, "wb") as f:
            f.write(data)
        out_path = os.path.join(tmpdir, f"output{ext}")

        proc = subprocess.run(
            [ffmpeg, "-hide_banner", "-loglevel", "error", "-y",
             "-i", in_path, *codec_args, out_path],
            capture_output=True,
            text=True,
            timeout=1800,
        )
        if proc.returncode != 0 or not os.path.exists(out_path):
            tail = (proc.stderr or "").strip().splitlines()[-3:]
            raise HTTPException(
                status_code=422,
                detail=f"Could not encode to {format.upper()}: " + " | ".join(tail),
            )

        with open(out_path, "rb") as f:
            encoded = f.read()

    return {
        "format": format.lower(),
        "ext": ext.lstrip("."),
        "mime": mime,
        "data": base64.b64encode(encoded).decode("ascii"),
    }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8010)
