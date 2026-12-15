"""Mock voice pipeline with Edge-TTS + deterministic modulated WAV fallback."""

from __future__ import annotations

import asyncio
import base64
import time

from app.config import Settings
from app.pipelines.base import EmitFn, TurnMetrics, VoicePipeline
from app.pipelines.providers import (
    DEFAULT_SAMPLE_RATE,
    limit_sentences,
    synthesize_edge_tts,
)


class MockVoicePipeline(VoicePipeline):
    """Offline-capable mock pipeline for UI/audio prototyping and benchmarking."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self._audio_buffer = bytearray()
        self._listening = False
        self._interrupted = False

    async def start_session(self, emit: EmitFn) -> None:
        await emit({"type": "state", "state": "idle"})

    async def process_audio_chunk(self, audio_bytes: bytes, emit: EmitFn) -> None:
        self._audio_buffer.extend(audio_bytes)
        if not self._listening:
            self._listening = True
            await emit({"type": "state", "state": "listening"})

    async def process_audio_end(self, emit: EmitFn) -> None:
        has_audio = len(self._audio_buffer) > 0
        self._audio_buffer.clear()
        self._listening = False
        if not has_audio:
            await emit({"type": "state", "state": "idle"})
            return
        await self._run_turn(
            prompt_text="Recebi sua fala perfeitamente. Como posso ajudar você hoje no totem?",
            stt_ms=45.0,
            emit=emit,
        )

    async def process_text_input(self, text: str, emit: EmitFn) -> None:
        cleaned = text.strip()
        if not cleaned:
            return
        lower = cleaned.lower()
        if "olá" in lower or "ola" in lower or "oi" in lower:
            reply = "Olá! Seja bem-vindo ao totem interativo. Como posso ajudar você hoje?"
        else:
            reply = f"Entendi: {cleaned}. Estou processando sua solicitação em tempo real."
        reply = limit_sentences(reply, self.settings.RESPONSE_MAX_SENTENCES)
        await self._run_turn(prompt_text=reply, stt_ms=0.0, emit=emit)

    async def _run_turn(self, prompt_text: str, stt_ms: float, emit: EmitFn) -> None:
        self._interrupted = False
        turn_start = time.perf_counter()

        await emit({"type": "state", "state": "thinking"})

        latency_s = max(0.0, self.settings.MOCK_LATENCY_MS / 1000.0)
        llm_start = time.perf_counter()
        if latency_s > 0:
            await asyncio.sleep(latency_s)
        llm_ms = (time.perf_counter() - llm_start) * 1000.0

        if self._interrupted:
            return

        tts_start = time.perf_counter()
        audio_bytes, audio_fmt = await synthesize_edge_tts(
            text=prompt_text,
            voice=self.settings.MOCK_TTS_VOICE,
            tts_rate=self.settings.TTS_RATE,
            timeout_s=2.5,
        )
        tts_ms = (time.perf_counter() - tts_start) * 1000.0

        if self._interrupted:
            return

        ttfa_ms = (time.perf_counter() - turn_start) * 1000.0
        await emit({"type": "state", "state": "speaking"})
        await emit(
            {
                "type": "audio_out",
                "format": audio_fmt,
                "sample_rate": DEFAULT_SAMPLE_RATE,
                "data": base64.b64encode(audio_bytes).decode("ascii"),
                "text": prompt_text,
            }
        )

        metrics = TurnMetrics(
            ttfa_ms=ttfa_ms,
            stt_ms=stt_ms,
            llm_ms=llm_ms,
            tts_ms=tts_ms,
            pipeline_mode=self.settings.VOICE_PIPELINE_MODE,
        )
        await emit(metrics.to_event())
        await emit({"type": "state", "state": "idle"})

    async def interrupt(self, emit: EmitFn) -> None:
        self._interrupted = True
        self._listening = False
        self._audio_buffer.clear()
        await emit({"type": "interrupt"})
        await emit({"type": "state", "state": "idle"})

    async def close(self) -> None:
        self._audio_buffer.clear()
