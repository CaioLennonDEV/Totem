"""Sentence-chunked streaming pipeline for lower time-to-first-audio."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import time
import uuid

from app.config import Settings
from app.history_db import save_message
from app.pipelines.base import EmitFn, TurnMetrics, VoicePipeline
from app.pipelines.providers import (
    DEFAULT_SAMPLE_RATE,
    is_compressed_audio,
    match_wake_word,
    stream_llm_sentences,
    synthesize_tts,
    transcribe_audio,
)


class StreamingChunkVoicePipeline(VoicePipeline):
    """Streams LLM text sentence-by-sentence into parallel TTS emission."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.session_id = settings.TOTEM_API_SESSION_ID.strip() or f"totem-{uuid.uuid4().hex[:8]}"
        self._audio_buffer = bytearray()
        self._listening = False
        self._interrupted = False
        self._active_tasks: set[asyncio.Task[object]] = set()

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
            if assistant_sentences:
                unique_sentences = list(dict.fromkeys(assistant_sentences))
                save_message(
                    self.session_id,
                    "assistant",
                    " ".join(unique_sentences),
                    model=f"{self.settings.LLM_PROVIDER}:{self.settings.GROQ_LLM_MODEL}",
                )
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

            if self.settings.WAKE_WORD_ENABLED:
                matched, cleaned_text = match_wake_word(transcript, self.settings.WAKE_WORD_PHRASE)
                await emit({"type": "transcript", "text": transcript, "wake_matched": matched})
                if not matched:
                    await emit({"type": "state", "state": "idle"})
                    return
                transcript = cleaned_text
            else:
                await emit({"type": "transcript", "text": transcript, "wake_matched": True})

            await self._stream_reply(transcript, turn_start, stt_ms, emit)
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
            await self._stream_reply(cleaned, turn_start, 0.0, emit)
        except Exception as exc:
            await emit({"type": "error", "message": str(exc)})
            await emit({"type": "state", "state": "idle"})

    async def _synth_timed(
        self,
        sentence: str,
        previous_text: str = "",
    ) -> tuple[bytes, str, float]:
        tts_start = time.perf_counter()
        audio_bytes, audio_fmt = await synthesize_tts(
            sentence,
            self.settings,
            previous_text=previous_text,
        )
        return audio_bytes, audio_fmt, (time.perf_counter() - tts_start) * 1000.0

    async def _stream_reply(
        self,
        user_text: str,
        turn_start: float,
        stt_ms: float,
        emit: EmitFn,
    ) -> None:
        llm_start = time.perf_counter()
        save_message(self.session_id, "user", user_text)
        assistant_sentences: list[str] = []
        tts_provider = self.settings.TTS_PROVIDER.lower()
        ttfa_ms: float | None = None
        llm_ms = 0.0
        total_tts_ms = 0.0
        speaking_emitted = False

        if tts_provider == "browser_tts":
            async for sentence in stream_llm_sentences(
                user_text, self.settings, session_id=self.session_id, on_event=emit
            ):
                if self._interrupted:
                    return
                assistant_sentences.append(sentence)
                if not speaking_emitted:
                    speaking_emitted = True
                    ttfa_ms = (time.perf_counter() - turn_start) * 1000.0
                    llm_ms = (time.perf_counter() - llm_start) * 1000.0
                    await emit({"type": "state", "state": "speaking"})
                await emit(
                    {
                        "type": "speak_text",
                        "text": sentence,
                        "rate": self.settings.TTS_RATE,
                    }
                )
            llm_ms = (time.perf_counter() - llm_start) * 1000.0
            await emit(
                TurnMetrics(
                    ttfa_ms=ttfa_ms or llm_ms,
                    stt_ms=stt_ms,
                    llm_ms=llm_ms,
                    tts_ms=0.0,
                    pipeline_mode=self.settings.VOICE_PIPELINE_MODE,
                ).to_event()
            )
            if assistant_sentences:
                unique_sentences = list(dict.fromkeys(assistant_sentences))
                save_message(
                    self.session_id,
                    "assistant",
                    " ".join(unique_sentences),
                    model=f"{self.settings.LLM_PROVIDER}:{self.settings.GROQ_LLM_MODEL}",
                )
            await emit({"type": "state", "state": "idle"})
            return

        queue: asyncio.Queue[tuple[str, asyncio.Task[tuple[bytes, str, float]]] | None] = asyncio.Queue()

        async def _produce() -> None:
            nonlocal llm_ms
            prev_sentence = ""
            try:
                async for sentence in stream_llm_sentences(
                    user_text, self.settings, session_id=self.session_id, on_event=emit
                ):
                    if self._interrupted:
                        return
                    assistant_sentences.append(sentence)
                    tts_task = asyncio.create_task(
                        self._synth_timed(sentence, previous_text=prev_sentence)
                    )
                    prev_sentence = sentence
                    self._active_tasks.add(tts_task)
                    tts_task.add_done_callback(self._active_tasks.discard)
                    await queue.put((sentence, tts_task))
            finally:
                llm_ms = (time.perf_counter() - llm_start) * 1000.0
                await queue.put(None)

        producer_task = asyncio.create_task(_produce())
        self._active_tasks.add(producer_task)
        producer_task.add_done_callback(self._active_tasks.discard)

        try:
            while True:
                item = await queue.get()
                if item is None:
                    break
                sentence, tts_task = item
                if self._interrupted:
                    tts_task.cancel()
                    continue

                try:
                    audio_bytes, audio_fmt, sentence_tts_ms = await tts_task
                except asyncio.CancelledError:
                    raise
                except Exception as exc:
                    await emit({"type": "error", "message": f"TTS error: {exc}"})
                    continue

                total_tts_ms += sentence_tts_ms
                if self._interrupted:
                    return
                assistant_sentences.append(sentence)

                if not speaking_emitted:
                    speaking_emitted = True
                    ttfa_ms = (time.perf_counter() - turn_start) * 1000.0
                    await emit({"type": "state", "state": "speaking"})

                await emit(
                    {
                        "type": "audio_out",
                        "format": audio_fmt,
                        "sample_rate": DEFAULT_SAMPLE_RATE,
                        "data": base64.b64encode(audio_bytes).decode("ascii"),
                        "text": sentence,
                    }
                )
            if assistant_sentences:
                unique_sentences = list(dict.fromkeys(assistant_sentences))
                save_message(
                    self.session_id,
                    "assistant",
                    " ".join(unique_sentences),
                    model=f"{self.settings.LLM_PROVIDER}:{self.settings.GROQ_LLM_MODEL}",
                )

            await producer_task
        finally:
            if not producer_task.done():
                producer_task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await producer_task

        if self._interrupted:
            return

        await emit(
            TurnMetrics(
                ttfa_ms=ttfa_ms or ((time.perf_counter() - turn_start) * 1000.0),
                stt_ms=stt_ms,
                llm_ms=llm_ms,
                tts_ms=total_tts_ms,
                pipeline_mode=self.settings.VOICE_PIPELINE_MODE,
            ).to_event()
        )
        await emit({"type": "state", "state": "idle"})

    async def interrupt(self, emit: EmitFn) -> None:
        self._interrupted = True
        self._listening = False
        self._audio_buffer.clear()
        for task in list(self._active_tasks):
            if not task.done():
                task.cancel()
        await emit({"type": "interrupt"})
        await emit({"type": "state", "state": "idle"})

    async def close(self) -> None:
        self._audio_buffer.clear()
        for task in list(self._active_tasks):
            if not task.done():
                task.cancel()
