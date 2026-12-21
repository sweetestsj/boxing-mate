#!/usr/bin/env python3
"""
Lightweight local zero-shot voice-cloning HTTP server for Boxing Mate on Mac mini (Apple Silicon).

Listens on 127.0.0.1:8890 by default and exposes:
  - GET  /health      -> {"ok": true, "backend": "<active-backend>", "available": true|false}
  - POST /synthesize  -> accepts JSON:
      {
        "text": "Left hand up! Protect your chin.",
        "persona": "custom",
        "voiceProfileId": "vp_0123456789abcdef",
        "sampleBase64": "<base64 reference audio>",
        "sampleMimeType": "audio/wav",
        "sampleFileName": "sample.wav"
      }
      Returns 200 OK with Content-Type: audio/wav and raw WAV audio bytes.

Optional authentication:
  Set LOCAL_VOICE_CLONE_API_KEY in the environment to require
  `Authorization: Bearer <key>` on POST /synthesize.

Supported local backends (install whichever works best on your Mac mini):
  - chatterbox : `pip install chatterbox-tts torchaudio`
  - mlx-audio  : `pip install mlx-audio`
  - f5-tts     : `pip install f5-tts`
  - auto       : tries chatterbox -> mlx-audio -> f5-tts (default)

Usage:
  python3 scripts/mac-voice-clone-server.py --host 127.0.0.1 --port 8890 --backend auto
"""

from __future__ import annotations

import argparse
import base64
import binascii
import hmac
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

MAX_REQUEST_BYTES = 15 * 1024 * 1024  # 15 MiB (covers 10 MiB sample in base64 + JSON)
MAX_SAMPLE_BYTES = 10 * 1024 * 1024
MAX_TEXT_LENGTH = 1200
SAFE_EXT_RE = re.compile(r"\A[a-z0-9]{1,8}\Z")
SAFE_PROFILE_ID_RE = re.compile(r"\Avp_[a-f0-9]{16}\Z")

MIME_TO_EXT = {
    "audio/webm": "webm",
    "audio/wav": "wav",
    "audio/x-wav": "wav",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "audio/x-m4a": "m4a",
    "audio/ogg": "ogg",
}


class BackendUnavailableError(RuntimeError):
    """Raised when the configured voice-cloning backend package/CLI is not installed."""


def _has_module(name: str) -> bool:
    return importlib.util.find_spec(name) is not None


def detect_backend(requested: str) -> str | None:
    candidates = [requested] if requested != "auto" else ["chatterbox", "mlx-audio", "f5-tts"]
    for backend in candidates:
        if backend == "chatterbox" and _has_module("chatterbox") and _has_module("torchaudio"):
            return "chatterbox"
        if backend == "mlx-audio" and _has_module("mlx_audio"):
            return "mlx-audio"
        if backend == "f5-tts" and shutil.which("f5-tts_infer-cli") is not None:
            return "f5-tts"
    return None


def convert_to_wav_if_needed(input_path: Path, work_dir: Path) -> Path:
    if input_path.suffix.lower() == ".wav":
        return input_path
    ffmpeg = shutil.which("ffmpeg")
    if ffmpeg is None:
        return input_path
    wav_path = work_dir / "reference.wav"
    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-i",
            str(input_path),
            "-ac",
            "1",
            "-ar",
            "24000",
            str(wav_path),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        timeout=30,
    )
    return wav_path


def _find_generated_wav(work_dir: Path, exclude: Path) -> Path:
    wavs = sorted(
        (p for p in work_dir.rglob("*.wav") if p.resolve() != exclude.resolve()),
        key=lambda p: p.stat().st_mtime,
        reverse=True,
    )
    if not wavs:
        raise RuntimeError("Voice-cloning backend did not produce a WAV output file.")
    return wavs[0]


def synthesize_with_chatterbox(
    text: str,
    ref_wav: Path,
    work_dir: Path,
    cache: dict[str, Any],
    lock: threading.Lock,
) -> bytes:
    import torch  # type: ignore[import-not-found]
    import torchaudio  # type: ignore[import-not-found]
    from chatterbox.tts import ChatterboxTTS  # type: ignore[import-not-found]

    with lock:
        model = cache.get("chatterbox_model")
        if model is None:
            device = "mps" if torch.backends.mps.is_available() else "cpu"
            model = ChatterboxTTS.from_pretrained(device=device)
            cache["chatterbox_model"] = model

        wav_tensor = model.generate(text, audio_prompt_path=str(ref_wav))
        out_path = work_dir / "output.wav"
        torchaudio.save(str(out_path), wav_tensor, model.sr)
        return out_path.read_bytes()


def synthesize_with_mlx_audio(text: str, ref_wav: Path, work_dir: Path) -> bytes:
    out_prefix = work_dir / "mlx_out"
    model_id = os.environ.get("MLX_AUDIO_MODEL", "mlx-community/csm-1b")
    cmd = [
        sys.executable,
        "-m",
        "mlx_audio.tts.generate",
        f"--model={model_id}",
        f"--text={text}",
        f"--ref_audio={ref_wav}",
        f"--file_prefix={out_prefix}",
        "--audio_format=wav",
    ]
    subprocess.run(cmd, check=True, timeout=120)
    return _find_generated_wav(work_dir, ref_wav).read_bytes()


def synthesize_with_f5_tts(text: str, ref_wav: Path, work_dir: Path) -> bytes:
    cli = shutil.which("f5-tts_infer-cli")
    if cli is None:
        raise BackendUnavailableError("f5-tts_infer-cli not found on PATH.")
    out_dir = work_dir / "f5_out"
    out_dir.mkdir(parents=True, exist_ok=True)
    ref_text = os.environ.get("F5_TTS_REF_TEXT", "")
    cmd = [
        cli,
        f"--ref_audio={ref_wav}",
        f"--ref_text={ref_text}",
        f"--gen_text={text}",
        f"--output_dir={out_dir}",
        "--output_file=output.wav",
    ]
    subprocess.run(cmd, check=True, timeout=120)
    return _find_generated_wav(out_dir, ref_wav).read_bytes()


def synthesize_audio(
    requested_backend: str,
    text: str,
    sample_bytes: bytes,
    sample_ext: str,
    model_cache: dict[str, Any],
    chatterbox_lock: threading.Lock,
) -> bytes:
    active_backend = detect_backend(requested_backend)
    if active_backend is None:
        raise BackendUnavailableError(
            "No local voice-cloning backend installed. Install one of: "
            "chatterbox-tts (+ torchaudio), mlx-audio, or f5-tts."
        )

    with tempfile.TemporaryDirectory(prefix="bm_clone_") as tmp:
        work_dir = Path(tmp)
        raw_sample = work_dir / f"sample.{sample_ext}"
        raw_sample.write_bytes(sample_bytes)
        ref_wav = convert_to_wav_if_needed(raw_sample, work_dir)

        if active_backend == "chatterbox":
            return synthesize_with_chatterbox(
                text, ref_wav, work_dir, model_cache, chatterbox_lock
            )
        if active_backend == "mlx-audio":
            return synthesize_with_mlx_audio(text, ref_wav, work_dir)
        if active_backend == "f5-tts":
            return synthesize_with_f5_tts(text, ref_wav, work_dir)
        raise BackendUnavailableError(f"Unsupported backend: {active_backend}")


def make_handler(requested_backend: str, api_key: str | None) -> type[BaseHTTPRequestHandler]:
    model_cache: dict[str, Any] = {}
    chatterbox_lock = threading.Lock()

    class VoiceCloneHandler(BaseHTTPRequestHandler):
        def _send_json(self, status: int, payload: dict[str, Any]) -> None:
            data = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(data)

        def _is_authorized(self) -> bool:
            if not api_key:
                return True
            auth = self.headers.get("Authorization", "")
            expected = f"Bearer {api_key}"
            return hmac.compare_digest(auth.encode("utf-8"), expected.encode("utf-8"))

        def do_GET(self) -> None:  # noqa: N802
            if self.path != "/health":
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
                return
            active = detect_backend(requested_backend)
            self._send_json(
                HTTPStatus.OK,
                {
                    "ok": True,
                    "backend": active or "none",
                    "available": active is not None,
                },
            )

        def do_POST(self) -> None:  # noqa: N802
            if self.path != "/synthesize":
                self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})
                return
            if not self._is_authorized():
                self._send_json(HTTPStatus.UNAUTHORIZED, {"error": "Unauthorized"})
                return

            try:
                content_length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid Content-Length"})
                return

            if content_length <= 0 or content_length > MAX_REQUEST_BYTES:
                self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "Payload out of bounds"})
                return

            raw_body = self.rfile.read(content_length)
            try:
                payload = json.loads(raw_body.decode("utf-8"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid JSON body"})
                return

            if not isinstance(payload, dict):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "JSON body must be an object"})
                return

            text = payload.get("text")
            profile_id = payload.get("voiceProfileId")
            sample_b64 = payload.get("sampleBase64")
            sample_mime = str(payload.get("sampleMimeType", "audio/wav")).split(";", 1)[0].strip().lower()

            if not isinstance(text, str) or not (1 <= len(text.strip()) <= MAX_TEXT_LENGTH):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid text"})
                return
            if not isinstance(profile_id, str) or not SAFE_PROFILE_ID_RE.fullmatch(profile_id):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid voiceProfileId"})
                return
            if not isinstance(sample_b64, str) or not sample_b64:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Missing sampleBase64"})
                return

            sample_ext = MIME_TO_EXT.get(sample_mime, "wav")
            if not SAFE_EXT_RE.fullmatch(sample_ext):
                sample_ext = "wav"

            try:
                sample_bytes = base64.b64decode(sample_b64, validate=True)
            except (binascii.Error, ValueError):
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid base64 audio sample"})
                return

            if len(sample_bytes) == 0 or len(sample_bytes) > MAX_SAMPLE_BYTES:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Audio sample size out of bounds"})
                return

            try:
                wav_bytes = synthesize_audio(
                    requested_backend=requested_backend,
                    text=text.strip(),
                    sample_bytes=sample_bytes,
                    sample_ext=sample_ext,
                    model_cache=model_cache,
                    chatterbox_lock=chatterbox_lock,
                )
            except BackendUnavailableError as exc:
                self._send_json(HTTPStatus.SERVICE_UNAVAILABLE, {"error": str(exc)})
                return
            except Exception as exc:  # pragma: no cover - runtime backend failure guard
                self._send_json(HTTPStatus.BAD_GATEWAY, {"error": f"Synthesis failed: {exc}"})
                return

            self.send_response(HTTPStatus.OK)
            self.send_header("Content-Type", "audio/wav")
            self.send_header("Content-Length", str(len(wav_bytes)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(wav_bytes)

        def log_message(self, fmt: str, *args: Any) -> None:
            sys.stderr.write(f"[voice-clone] {self.address_string()} - {fmt % args}\n")

    return VoiceCloneHandler


def main() -> None:
    parser = argparse.ArgumentParser(description="Boxing Mate local zero-shot voice-cloning server")
    parser.add_argument("--host", default=os.environ.get("VOICE_CLONE_HOST", "127.0.0.1"))
    parser.add_argument("--port", type=int, default=int(os.environ.get("VOICE_CLONE_PORT", "8890")))
    parser.add_argument(
        "--backend",
        choices=("auto", "chatterbox", "mlx-audio", "f5-tts"),
        default=os.environ.get("VOICE_CLONE_BACKEND", "auto"),
    )
    args = parser.parse_args()

    api_key = os.environ.get("LOCAL_VOICE_CLONE_API_KEY", "").strip() or None
    active = detect_backend(args.backend)
    server = ThreadingHTTPServer((args.host, args.port), make_handler(args.backend, api_key))
    bound_host, bound_port = server.server_address[:2]
    print(
        f"[voice-clone] listening on http://{bound_host}:{bound_port}/synthesize "
        f"(requested={args.backend}, active={active or 'none'}, auth={'bearer' if api_key else 'none'})",
        flush=True,
    )
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("[voice-clone] shutting down...", flush=True)
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
