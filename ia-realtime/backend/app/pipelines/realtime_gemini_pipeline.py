"""Gemini Multimodal Live WebSocket voice pipeline adapter."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import time
from typing import Any

import websockets

from app.config import Settings
from app.pipelines.base import EmitFn, TurnMetrics, VoicePipeline
from app.pipelines.providers import build_ssl_context


class RealtimeGeminiPipeline(VoicePipeline):
    """Bidirectional WebSocket adapter for Gemini Live API."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._ws: Any = None
        self._recv_task: asyncio.Task[None] | None = None
        self._turn_start: float | None = None
        self._ttfa_emitted = False

    async def start_session(self, emit: EmitFn) -> None:
        if not self.settings.GEMINI_API_KEY:
            await emit(
                {
                    "type": "error",
                    "message": "GEMINI_API_KEY is missing. Set GEMINI_API_KEY in .env to use realtime_gemini.",
                }
            )
            await emit({"type": "state", "state": "idle"})
            return

        model = self.settings.GEMINI_MODEL or "gemini-2.5-flash-native-audio-preview"
        url = (
            "wss://generativelanguage.googleapis.com/ws/"
            "google.ai.generativelanguage.v1alpha.GenerativeService.BidiGenerateContent"
            f"?key={self.settings.GEMINI_API_KEY}"
        )
        try:
            self._ws = await websockets.connect(url, ssl=build_ssl_context())
            setup_msg = {
                "setup": {
                    "model": f"models/{model}",
                    "generation_config": {"response_modalities": ["AUDIO"]},
                    "system_instruction": {"parts": [{"text": self.settings.SYSTEM_PROMPT}]},
                }
            }
            await self._ws.send(json.dumps(setup_msg))
            self._recv_task = asyncio.create_task(self._listen_loop(emit))
            await emit({"type": "state", "state": "idle"})
        except Exception as exc:
            await emit({"type": "error", "message": f"Failed to connect to Gemini Live API: {exc}"})
            await emit({"type": "state", "state": "idle"})

    async def _listen_loop(self, emit: EmitFn) -> None:
        if self._ws is None:
            return
        try:
            async for raw in self._ws:
                payload = json.loads(raw)
                server_content = payload.get("serverContent") or {}
                if server_content.get("interrupted"):
                    await emit({"type": "interrupt"})
                    await emit({"type": "state", "state": "idle"})
                    continue

                model_turn = server_content.get("modelTurn") or {}
                for part in model_turn.get("parts", []):
                    inline = part.get("inlineData") or {}
                    if inline.get("data"):
                        if not self._ttfa_emitted and self._turn_start is not None:
                            self._ttfa_emitted = True
                            ttfa_ms = (time.perf_counter() - self._turn_start) * 1000.0
                            await emit({"type": "state", "state": "speaking"})
                            await emit(
                                TurnMetrics(
                                    ttfa_ms=ttfa_ms,
                                    stt_ms=0.0,
                                    llm_ms=ttfa_ms,
                                    tts_ms=0.0,
                                    pipeline_mode=self.settings.VOICE_PIPELINE_MODE,
                                ).to_event()
                            )
                        await emit(
                            {
                                "type": "audio_out",
                                "format": "pcm16",
                                "sample_rate": 24000,
                                "data": inline["data"],
                                "text": part.get("text", ""),
                            }
                        )

                if server_content.get("turnComplete"):
                    await emit({"type": "state", "state": "idle"})
                    self._turn_start = None
                    self._ttfa_emitted = False
        except asyncio.CancelledError:
            return
        except Exception as exc:
            await emit({"type": "error", "message": f"Gemini Live stream error: {exc}"})
            await emit({"type": "state", "state": "idle"})

    async def process_audio_chunk(self, audio_bytes: bytes, emit: EmitFn) -> None:
        if self._ws is None:
            await emit(
                {
                    "type": "error",
                    "message": "Gemini Live session is not connected (check GEMINI_API_KEY).",
                }
            )
            return
        if self._turn_start is None:
            self._turn_start = time.perf_counter()
            self._ttfa_emitted = False
            await emit({"type": "state", "state": "listening"})
        msg = {
            "realtime_input": {
                "media_chunks": [
                    {
                        "mime_type": "audio/pcm;rate=16000",
                        "data": base64.b64encode(audio_bytes).decode("ascii"),
                    }
                ]
            }
        }
        await self._ws.send(json.dumps(msg))

    async def process_text_input(self, text: str, emit: EmitFn) -> None:
        if self._ws is None:
            await emit(
                {
                    "type": "error",
                    "message": "Gemini Live session is not connected (check GEMINI_API_KEY).",
                }
            )
            return
        self._turn_start = time.perf_counter()
        self._ttfa_emitted = False
        await emit({"type": "state", "state": "thinking"})
        msg = {
            "client_content": {
                "turns": [{"role": "user", "parts": [{"text": text}]}],
                "turn_complete": True,
            }
        }
        await self._ws.send(json.dumps(msg))

    async def interrupt(self, emit: EmitFn) -> None:
        self._turn_start = None
        self._ttfa_emitted = False
        await emit({"type": "interrupt"})
        await emit({"type": "state", "state": "idle"})

    async def close(self) -> None:
        if self._recv_task is not None:
            self._recv_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self._recv_task
        if self._ws is not None:
            with contextlib.suppress(Exception):
                await self._ws.close()
            self._ws = None
