"""OpenAI Realtime API WebSocket voice pipeline adapter."""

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


class RealtimeOpenAIPipeline(VoicePipeline):
    """Bidirectional WebSocket adapter for OpenAI Realtime API."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._ws: Any = None
        self._recv_task: asyncio.Task[None] | None = None
        self._turn_start: float | None = None
        self._ttfa_emitted = False

    async def start_session(self, emit: EmitFn) -> None:
        if not self.settings.OPENAI_API_KEY:
            await emit(
                {
                    "type": "error",
                    "message": "OPENAI_API_KEY is missing. Set OPENAI_API_KEY in .env to use realtime_openai.",
                }
            )
            await emit({"type": "state", "state": "idle"})
            return

        model = self.settings.OPENAI_REALTIME_MODEL or "gpt-4o-realtime-preview"
        url = f"wss://api.openai.com/v1/realtime?model={model}"
        headers = {
            "Authorization": f"Bearer {self.settings.OPENAI_API_KEY}",
            "OpenAI-Beta": "realtime=v1",
        }
        try:
            self._ws = await websockets.connect(
                url,
                additional_headers=headers,
                ssl=build_ssl_context(),
            )
            await self._ws.send(
                json.dumps(
                    {
                        "type": "session.update",
                        "session": {
                            "instructions": self.settings.SYSTEM_PROMPT,
                            "modalities": ["audio", "text"],
                        },
                    }
                )
            )
            self._recv_task = asyncio.create_task(self._listen_loop(emit))
            await emit({"type": "state", "state": "idle"})
        except Exception as exc:
            await emit({"type": "error", "message": f"Failed to connect to OpenAI Realtime: {exc}"})
            await emit({"type": "state", "state": "idle"})

    async def _listen_loop(self, emit: EmitFn) -> None:
        if self._ws is None:
            return
        try:
            async for raw in self._ws:
                event = json.loads(raw)
                etype = event.get("type", "")
                if etype == "response.audio.delta" and event.get("delta"):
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
                            "data": event["delta"],
                            "text": "",
                        }
                    )
                elif etype == "response.done":
                    await emit({"type": "state", "state": "idle"})
                    self._turn_start = None
                    self._ttfa_emitted = False
                elif etype == "error":
                    msg = (event.get("error") or {}).get("message", "OpenAI Realtime error")
                    await emit({"type": "error", "message": msg})
        except asyncio.CancelledError:
            return
        except Exception as exc:
            await emit({"type": "error", "message": f"OpenAI Realtime stream error: {exc}"})
            await emit({"type": "state", "state": "idle"})

    async def process_audio_chunk(self, audio_bytes: bytes, emit: EmitFn) -> None:
        if self._ws is None:
            await emit(
                {
                    "type": "error",
                    "message": "OpenAI Realtime session is not connected (check OPENAI_API_KEY).",
                }
            )
            return
        if self._turn_start is None:
            self._turn_start = time.perf_counter()
            self._ttfa_emitted = False
            await emit({"type": "state", "state": "listening"})
        await self._ws.send(
            json.dumps(
                {
                    "type": "input_audio_buffer.append",
                    "audio": base64.b64encode(audio_bytes).decode("ascii"),
                }
            )
        )

    async def process_audio_end(self, emit: EmitFn) -> None:
        if self._ws is None:
            return
        await emit({"type": "state", "state": "thinking"})
        await self._ws.send(json.dumps({"type": "input_audio_buffer.commit"}))
        await self._ws.send(json.dumps({"type": "response.create"}))

    async def process_text_input(self, text: str, emit: EmitFn) -> None:
        if self._ws is None:
            await emit(
                {
                    "type": "error",
                    "message": "OpenAI Realtime session is not connected (check OPENAI_API_KEY).",
                }
            )
            return
        self._turn_start = time.perf_counter()
        self._ttfa_emitted = False
        await emit({"type": "state", "state": "thinking"})
        await self._ws.send(
            json.dumps(
                {
                    "type": "conversation.item.create",
                    "item": {
                        "type": "message",
                        "role": "user",
                        "content": [{"type": "input_text", "text": text}],
                    },
                }
            )
        )
        await self._ws.send(json.dumps({"type": "response.create"}))

    async def interrupt(self, emit: EmitFn) -> None:
        self._turn_start = None
        self._ttfa_emitted = False
        if self._ws is not None:
            with contextlib.suppress(Exception):
                await self._ws.send(json.dumps({"type": "response.cancel"}))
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
