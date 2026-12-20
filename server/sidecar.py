#!/usr/bin/env python3
"""Entry point for the bundled stem-splitter backend sidecar.

Adds the directory that contains bundled shared libraries (ffmpeg) and model
weights to the runtime search path / HF cache, then runs the FastAPI app.
PyInstaller packs the real app.py next to this file inside _MEIPASS.
"""

from __future__ import annotations

import os
import sys

HERE = os.path.dirname(os.path.abspath(sys.argv[0]))
MEIPASS = getattr(sys, "_MEIPASS", HERE)

# Bundled ffmpeg sits next to the sidecar binary.
os.environ["PATH"] = HERE + os.pathsep + os.environ.get("PATH", "")

# Model weights (HTDemucs-6s) are bundled under models/ so the app runs offline.
os.environ.setdefault("HF_HOME", os.path.join(HERE, "models"))

# The FastAPI app lives in the PyInstaller extraction dir.
sys.path.insert(0, MEIPASS)

import uvicorn  # noqa: E402

from app import app  # noqa: E402

if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=8010, log_level="info")
