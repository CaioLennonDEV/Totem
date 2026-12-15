"""Sequential STT -> LLM -> TTS cascade voice pipeline."""

from __future__ import annotations

import asyncio
import base64
import time
import uuid

from app.config import Settings
from app.pipelines.base import EmitFn, TurnMetrics, VoicePipeline
from app.pipelines.providers import (
    DEFAULT_SAMPLE_RATE,
    generate_llm_reply,
    is_compressed_audio,
    match_wake_word,
    synthesize_tts,
    transcribe_audio,
)


class CascadeVoicePipeline(VoicePipeline):
    """Modular cascade pipeline supporting configurable STT, LLM and TTS providers."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.session_id = settings.TOTEM_API_SESSION_ID.strip() or f"totem-{uuid.uuid4().hex[:8]}"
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
        raw_audio = bytes(self._audio_buffer)
        self._audio_buffer.clear()
        self._listening = False
        min_bytes = 1000 if is_compressed_audio(raw_audio) else 11200
        if len(raw_audio) < min_bytes:
            await emit({"type": "state", "state": "idle"})
            return

        self._interrupted = False
        turn_start = time.perf_counter()
        await emit({"type": "state", "state": "thinking"})

        try:
            stt_start = time.perf_counter()
            transcript = await transcribe_audio(raw_audio, self.settings)
            stt_ms = (time.perf_counter() - stt_start) * 1000.0
            if not transcript.strip():
                await emit({"type": "state", "state": "idle"})
                return

            matched = True
            if self.settings.WAKE_WORD_ENABLED:
                matched, cleaned_text = match_wake_word(transcript, self.settings.WAKE_WORD_PHRASE)
                await emit({"type": "transcript", "text": transcript, "wake_matched": matched})
                if not matched:
                    await emit({"type": "state", "state": "idle"})
                    return
                transcript = cleaned_text
            else:
                await emit({"type": "transcript", "text": transcript, "wake_matched": True})

            await self._complete_from_text(transcript, turn_start, stt_ms, emit)
        except Exception as exc:
            await emit({"type": "error", "message": str(exc)})
            await emit({"type": "state", "state": "idle"})

    async def process_text_input(self, text: str, emit: EmitFn) -> None:
        cleaned = text.strip()
        if not cleaned:
            return
        self._interrupted = False
        turn_start = time.perf_counter()
        await emit({"type": "state", "state": "thinking"})
        try:
            await self._complete_from_text(cleaned, turn_start, 0.0, emit)
        except Exception as exc:
            await emit({"type": "error", "message": str(exc)})
            await emit({"type": "state", "state": "idle"})

    async def _complete_from_text(
        self,
        user_text: str,
        turn_start: float,
        stt_ms: float,
        emit: EmitFn,
    ) -> None:
        filler_task: asyncio.Task[None] | None = None
        if self.settings.FILLER_ENABLED and self.settings.filler_phrase_list():
            filler_task = asyncio.create_task(self._maybe_emit_filler(emit))

        try:
            llm_start = time.perf_counter()
            reply_text = await generate_llm_reply(
                user_text, self.settings, session_id=self.session_id
            )
            llm_ms = (time.perf_counter() - llm_start) * 1000.0
        finally:
            if filler_task is not None and not filler_task.done():
                filler_task.cancel()

        if self._interrupted:
            return

        tts_start = time.perf_counter()
        audio_bytes, audio_fmt = await synthesize_tts(reply_text, self.settings)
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
                "text": reply_text,
            }
        )
        await emit(
            TurnMetrics(
                ttfa_ms=ttfa_ms,
                stt_ms=stt_ms,
                llm_ms=llm_ms,
                tts_ms=tts_ms,
                pipeline_mode=self.settings.VOICE_PIPELINE_MODE,
            ).to_event()
        )
        await emit({"type": "state", "state": "idle"})

    async def _maybe_emit_filler(self, emit: EmitFn) -> None:
        try:
            await asyncio.sleep(max(0.1, self.settings.FILLER_DELAY_MS / 1000.0))
            if self._interrupted:
                return
            phrases = self.settings.filler_phrase_list()
            if not phrases:
                return
            filler_text = phrases[0]
            audio_bytes, audio_fmt = await synthesize_tts(filler_text, self.settings)
            if self._interrupted:
                return
            await emit({"type": "state", "state": "speaking"})
            await emit(
                {
                    "type": "audio_out",
                    "format": audio_fmt,
                    "sample_rate": DEFAULT_SAMPLE_RATE,
                    "data": base64.b64encode(audio_bytes).decode("ascii"),
                    "text": filler_text,
                }
            )
        except asyncio.CancelledError:
            return
        except Exception:
            return

    async def interrupt(self, emit: EmitFn) -> None:
        self._interrupted = True
        self._listening = False
        self._audio_buffer.clear()
        await emit({"type": "interrupt"})
        await emit({"type": "state", "state": "idle"})

    async def close(self) -> None:
        self._audio_buffer.clear()
