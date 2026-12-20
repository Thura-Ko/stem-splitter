"""Local demucs stem-separation backend for Stem Splitter.

Run with:
    server/.venv/bin/uvicorn app:app --host 127.0.0.1 --port 8000

Endpoints:
    GET  /api/health          -> {"status": "ok", "model_loaded": bool}
    POST /api/separate        -> multipart file upload; JSON with stems as WAV base64
"""

from __future__ import annotations

import base64
import io
import os
import tempfile
import threading
from contextlib import asynccontextmanager

import numpy as np
import soundfile as sf
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.middleware.cors import CORSMiddleware

MODEL_NAME = os.environ.get("DEMUCS_MODEL", "htdemucs")
MAX_UPLOAD_BYTES = 300 * 1024 * 1024  # 300 MB, matches the frontend cap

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
        raise HTTPException(status_code=413, detail="File exceeds 300 MB limit.")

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
        # demucs sources for htdemucs: ['drums', 'bass', 'other', 'vocals']
        # Instrumental = sum of all non-vocal sources.
        names = model.sources
        try:
            voc_idx = names.index("vocals")
        except ValueError:
            raise HTTPException(status_code=500, detail="Model has no vocals source.")

        voc = sources[voc_idx]
        inst = sources.sum(dim=0) - voc

        for key, arr in (("vocals", voc), ("instrumental", inst)):
            audio = arr.numpy().T.astype(np.float32)  # (samples, channels)
            buf = io.BytesIO()
            sf.write(buf, audio, sr, format="WAV", subtype="PCM_16")
            stems[key] = base64.b64encode(buf.getvalue()).decode("ascii")

        return {
            "sampleRate": sr,
            "stems": stems,
        }


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)
