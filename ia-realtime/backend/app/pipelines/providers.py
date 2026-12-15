"""Shared provider helpers (audio synthesis, STT, LLM, TTS) for modular pipelines."""

from __future__ import annotations

import asyncio
import io
import json
import logging
import math
import re
import ssl
import struct
import unicodedata
import wave
from collections.abc import AsyncIterator, Awaitable, Callable
from pathlib import Path
from typing import Any

EmitFn = Callable[[dict[str, Any]], Awaitable[None]]

import edge_tts
import edge_tts.communicate as edge_tts_communicate
import httpx

from app.config import ROOT_DIR, Settings

logger = logging.getLogger(__name__)
DEFAULT_SAMPLE_RATE = 24000
_SENTENCE_END_RE = re.compile(r"^(.*?[.!?])(?:\s+(.*))?$", re.DOTALL)

_http_client: httpx.AsyncClient | None = None
_http_client_loop: asyncio.AbstractEventLoop | None = None
_elevenlabs_sem: asyncio.Semaphore | None = None
_elevenlabs_sem_loop: asyncio.AbstractEventLoop | None = None
_kokoro_cache: dict[tuple[str, str], Any] = {}
_piper_cache: dict[str, Any] = {}
_qwen3_tts_cache: dict[str, Any] = {}
_mms_tts_cache: dict[str, Any] = {}
_tiny_voca_cache: Any = None


def build_ssl_context(ca_bundle: str = "") -> ssl.SSLContext:
    """Create an SSLContext using the OS trusted certificate store."""
    ctx = ssl.create_default_context()
    if ca_bundle:
        ctx.load_verify_locations(cafile=ca_bundle)
    return ctx


def get_http_client() -> httpx.AsyncClient:
    """Return a reusable keep-alive AsyncClient bound to the current event loop."""
    global _http_client, _http_client_loop
    loop = asyncio.get_running_loop()
    if _http_client is None or _http_client.is_closed or _http_client_loop is not loop:
        _http_client = httpx.AsyncClient(
            timeout=20.0,
            verify=build_ssl_context(),
            limits=httpx.Limits(max_keepalive_connections=10, max_connections=20),
        )
        _http_client_loop = loop
    return _http_client


def _get_elevenlabs_semaphore() -> asyncio.Semaphore:
    """Limit concurrent ElevenLabs requests to 2 (free-tier concurrency cap) per loop."""
    global _elevenlabs_sem, _elevenlabs_sem_loop
    loop = asyncio.get_running_loop()
    if _elevenlabs_sem is None or _elevenlabs_sem_loop is not loop:
        _elevenlabs_sem = asyncio.Semaphore(2)
        _elevenlabs_sem_loop = loop
    return _elevenlabs_sem


# Ensure edge-tts uses the OS certificate store (e.g. Windows corporate root CAs)
# instead of certifi's static bundle.
edge_tts_communicate.SSL_CTX = build_ssl_context()


def synthesize_modulated_wav(
    text: str,
    sample_rate: int = DEFAULT_SAMPLE_RATE,
    tts_rate: float = 1.05,
) -> bytes:
    """Generate a 24kHz mono 16-bit PCM WAV with speech-like syllabic amplitude modulation.

    Used as a reliable offline fallback so Web Audio AnalyserNode always receives
    realistic varying amplitude levels when cloud TTS is unavailable.
    """
    word_count = max(3, min(18, len(text.split())))
    base_duration = max(1.1, min(4.2, word_count * 0.24 / max(0.5, tts_rate)))
    total_samples = int(sample_rate * base_duration)

    syllable_hz = 4.6 * max(0.7, min(1.5, tts_rate))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate)

        frames = bytearray()
        for i in range(total_samples):
            t = i / sample_rate
            # Global fade-in / fade-out
            fade_in = min(1.0, t / 0.06)
            fade_out = min(1.0, (base_duration - t) / 0.12)
            # Syllabic envelope with micro-pauses
            syllable = 0.5 * (1.0 + math.sin(2.0 * math.pi * syllable_hz * t - math.pi / 2))
            pause_mod = 0.25 + 0.75 * max(0.0, math.sin(2.0 * math.pi * 1.15 * t + 0.4))
            envelope = fade_in * fade_out * (0.18 + 0.82 * (syllable**1.4)) * pause_mod

            # Formant-like harmonic blend with subtle pitch contour
            f0 = 175.0 + 28.0 * math.sin(2.0 * math.pi * 1.6 * t)
            carrier = (
                0.55 * math.sin(2.0 * math.pi * f0 * t)
                + 0.28 * math.sin(2.0 * math.pi * (f0 * 2.0) * t)
                + 0.17 * math.sin(2.0 * math.pi * (f0 * 3.1) * t)
            )
            sample_val = max(-1.0, min(1.0, carrier * envelope * 0.55))
            frames.extend(struct.pack("<h", int(sample_val * 32767)))

        wav_file.writeframes(bytes(frames))

    return buf.getvalue()


def _edge_rate_str(tts_rate: float) -> str:
    pct = int(round((tts_rate - 1.0) * 100))
    pct = max(-50, min(100, pct))
    return f"{pct:+d}%"


async def synthesize_edge_tts(
    text: str,
    voice: str,
    tts_rate: float = 1.05,
    timeout_s: float = 8.0,
) -> tuple[bytes, str]:
    """Synthesize MP3 bytes with edge-tts, falling back to modulated WAV if offline."""
    import asyncio

    async def _run() -> bytes:
        edge_tts_communicate.SSL_CTX = build_ssl_context()
        communicate = edge_tts.Communicate(
            text=text,
            voice=voice,
            rate=_edge_rate_str(tts_rate),
        )
        chunks = bytearray()
        async for msg in communicate.stream():
            if msg.get("type") == "audio":
                chunks.extend(msg["data"])
        return bytes(chunks)

    try:
        audio_bytes = await asyncio.wait_for(_run(), timeout=timeout_s)
        if audio_bytes:
            return audio_bytes, "mp3"
    except Exception:
        pass

    return synthesize_modulated_wav(text, sample_rate=DEFAULT_SAMPLE_RATE, tts_rate=tts_rate), "wav"


def limit_sentences(text: str, max_sentences: int) -> str:
    """Trim text to at most max_sentences sentences."""
    if max_sentences <= 0:
        return text.strip()
    parts: list[str] = []
    current = []
    for ch in text.strip():
        current.append(ch)
        if ch in ".!?":
            sentence = "".join(current).strip()
            if sentence:
                parts.append(sentence)
            current = []
            if len(parts) >= max_sentences:
                break
    if len(parts) < max_sentences and current:
        tail = "".join(current).strip()
        if tail:
            parts.append(tail)
    return " ".join(parts) if parts else text.strip()


def _strip_accents(text: str) -> str:
    return "".join(
        ch for ch in unicodedata.normalize("NFD", text) if unicodedata.category(ch) != "Mn"
    )


def match_wake_word(transcript: str, wake_phrase: str) -> tuple[bool, str]:
    """Check if wake_phrase appears in transcript (ignoring case/accents/punctuation)."""
    phrase_words = re.findall(r"[a-z0-9]+", _strip_accents(wake_phrase).lower())
    if not phrase_words:
        return True, transcript.strip()

    # Extract original word tokens with their normalized text and character spans.
    tokens: list[tuple[str, int, int]] = []
    for m in re.finditer(r"\w+", transcript, flags=re.UNICODE):
        norm_word = re.sub(r"[^a-z0-9]", "", _strip_accents(m.group(0)).lower())
        if norm_word:
            tokens.append((norm_word, m.start(), m.end()))

    n_phrase = len(phrase_words)
    for i in range(len(tokens) - n_phrase + 1):
        if [tokens[i + k][0] for k in range(n_phrase)] == phrase_words:
            start_idx = tokens[i][1]
            end_idx = tokens[i + n_phrase - 1][2]
            before = transcript[:start_idx].strip()
            after = re.sub(r"^[\s,.;:!?-]+", "", transcript[end_idx:]).strip()
            remainder = " ".join(part for part in (before, after) if part).strip()
            return True, (remainder if remainder else "Olá!")

    return False, ""


def ensure_wav_bytes(audio_bytes: bytes, sample_rate: int = 16000) -> bytes:
    """Wrap raw 16-bit mono PCM bytes in a WAV container if no RIFF header is present."""
    if len(audio_bytes) >= 4 and audio_bytes[:4] == b"RIFF":
        return audio_bytes

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(sample_rate)
        wav_file.writeframes(audio_bytes)
    return buf.getvalue()


def is_compressed_audio(audio_bytes: bytes) -> bool:
    """Return True if bytes start with a known compressed container signature."""
    if len(audio_bytes) >= 4 and audio_bytes[:4] in (b"\x1a\x45\xdf\xa3", b"OggS"):
        return True
    if len(audio_bytes) >= 12 and b"ftyp" in audio_bytes[4:12]:
        return True
    return False


def detect_audio_upload(audio_bytes: bytes, mime_type: str = "") -> tuple[str, bytes, str]:
    """Return (filename, payload_bytes, content_type) for STT upload."""
    lower_mime = mime_type.lower()
    if "webm" in lower_mime or (len(audio_bytes) >= 4 and audio_bytes[:4] == b"\x1a\x45\xdf\xa3"):
        return ("audio.webm", audio_bytes, "audio/webm")
    if "mp4" in lower_mime or "m4a" in lower_mime or (len(audio_bytes) >= 12 and b"ftyp" in audio_bytes[4:12]):
        return ("audio.m4a", audio_bytes, "audio/mp4")
    if "ogg" in lower_mime or (len(audio_bytes) >= 4 and audio_bytes[:4] == b"OggS"):
        return ("audio.ogg", audio_bytes, "audio/ogg")
    return ("audio.wav", ensure_wav_bytes(audio_bytes, sample_rate=16000), "audio/wav")


async def transcribe_audio(audio_bytes: bytes, settings: Settings, mime_type: str = "") -> str:
    """Transcribe audio bytes using the configured STT_PROVIDER."""
    provider = settings.STT_PROVIDER.lower()
    if provider == "mock":
        return "Olá totem, pode me ajudar?"

    if provider == "groq_whisper":
        if not settings.GROQ_API_KEY:
            raise ValueError("GROQ_API_KEY is required when STT_PROVIDER=groq_whisper")
        filename, payload_bytes, content_type = detect_audio_upload(audio_bytes, mime_type)
        url = "https://api.groq.com/openai/v1/audio/transcriptions"
        headers = {"Authorization": f"Bearer {settings.GROQ_API_KEY}"}
        files = {"file": (filename, payload_bytes, content_type)}
        data = {
            "model": settings.GROQ_STT_MODEL or "whisper-large-v3",
            "language": "pt",
            "temperature": "0",
            "prompt": f"{settings.WAKE_WORD_PHRASE}. Conversa natural em português do Brasil.",
        }
        client = get_http_client()
        resp = await client.post(url, headers=headers, files=files, data=data, timeout=15.0)
        resp.raise_for_status()
        return resp.json().get("text", "").strip()

    if provider == "openai_whisper":
        if not settings.OPENAI_API_KEY:
            raise ValueError("OPENAI_API_KEY is required when STT_PROVIDER=openai_whisper")
        filename, payload_bytes, content_type = detect_audio_upload(audio_bytes, mime_type)
        url = "https://api.openai.com/v1/audio/transcriptions"
        headers = {"Authorization": f"Bearer {settings.OPENAI_API_KEY}"}
        files = {"file": (filename, payload_bytes, content_type)}
        data = {"model": "whisper-1", "language": "pt", "temperature": "0"}
        client = get_http_client()
        resp = await client.post(url, headers=headers, files=files, data=data, timeout=15.0)
        resp.raise_for_status()
        return resp.json().get("text", "").strip()

    if provider == "faster_whisper":
        raise ValueError(
            "STT_PROVIDER=faster_whisper requires the optional local faster-whisper runtime to be installed."
        )

    raise ValueError(f"Unsupported STT_PROVIDER: {settings.STT_PROVIDER}")


def clean_text_for_tts(text: str) -> str:
    """Strip Markdown formatting and bullet symbols so TTS reads text naturally."""
    cleaned = text.replace("\r\n", "\n")
    cleaned = re.sub(r"^\s{0,3}#{1,6}\s+", "", cleaned, flags=re.MULTILINE)
    cleaned = re.sub(r"^\s*[-*•]+\s+", "", cleaned, flags=re.MULTILINE)
    cleaned = re.sub(r"(\*\*|__|\*|_|`)", "", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned.strip()


async def generate_llm_reply(
    user_text: str,
    settings: Settings,
    session_id: str = "sessao-padrao-totem",
) -> str:
    """Generate a concise reply using the configured LLM_PROVIDER."""
    provider = settings.LLM_PROVIDER.lower()
    if provider == "mock":
        return limit_sentences(
            f"Olá! Ouvi você dizer: {user_text}. Estou pronto para ajudar no totem interativo.",
            settings.RESPONSE_MAX_SENTENCES,
        )

    if provider == "totem_api":
        url = f"{settings.TOTEM_API_BASE_URL.rstrip('/')}/webhook"
        payload = {"sessionId": session_id, "message": user_text}
        client = get_http_client()
        resp = await client.post(url, json=payload, timeout=settings.TOTEM_API_TIMEOUT_S)
        resp.raise_for_status()
        raw_reply = resp.json().get("resposta", "")
        return clean_text_for_tts(raw_reply)

    if provider == "n8n":
        data = await _call_n8n_webhook(user_text, settings, session_id)
        raw_reply = str(data.get("resposta") or data.get("output") or "")
        return clean_text_for_tts(raw_reply)

    if provider == "gemini":
        if not settings.GEMINI_API_KEY:
            raise ValueError("GEMINI_API_KEY is required when LLM_PROVIDER=gemini")
        model = settings.GEMINI_MODEL or "gemini-2.5-flash"
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
        payload: dict[str, Any] = {
            "system_instruction": {"parts": [{"text": settings.SYSTEM_PROMPT}]},
            "contents": [{"role": "user", "parts": [{"text": user_text}]}],
        }
        client = get_http_client()
        resp = await client.post(url, params={"key": settings.GEMINI_API_KEY}, json=payload)
        resp.raise_for_status()
        candidates = resp.json().get("candidates", [])
        text = (
            candidates[0]["content"]["parts"][0]["text"]
            if candidates
            else "Não consegui gerar uma resposta agora."
        )
        return limit_sentences(text, settings.RESPONSE_MAX_SENTENCES)

    if provider in ("openai", "groq"):
        is_groq = provider == "groq"
        api_key = settings.GROQ_API_KEY if is_groq else settings.OPENAI_API_KEY
        if not api_key:
            key_name = "GROQ_API_KEY" if is_groq else "OPENAI_API_KEY"
            raise ValueError(f"{key_name} is required when LLM_PROVIDER={provider}")
        url = (
            "https://api.groq.com/openai/v1/chat/completions"
            if is_groq
            else "https://api.openai.com/v1/chat/completions"
        )
        model = (settings.GROQ_LLM_MODEL or "openai/gpt-oss-20b") if is_groq else "gpt-4o-mini"
        payload = {
            "model": model,
            "messages": [
                {"role": "system", "content": settings.SYSTEM_PROMPT},
                {"role": "user", "content": user_text},
            ],
            "max_tokens": 300,
        }
        client = get_http_client()
        resp = await client.post(
            url,
            headers={"Authorization": f"Bearer {api_key}"},
            json=payload,
        )
        resp.raise_for_status()
        text = (resp.json()["choices"][0]["message"].get("content") or "").strip()
        return limit_sentences(text, settings.RESPONSE_MAX_SENTENCES)

    if provider == "ollama":
        url = f"{settings.OLLAMA_BASE_URL.rstrip('/')}/api/chat"
        payload = {
            "model": settings.OLLAMA_MODEL,
            "stream": False,
            "messages": [
                {"role": "system", "content": settings.SYSTEM_PROMPT},
                {"role": "user", "content": user_text},
            ],
        }
        client = get_http_client()
        resp = await client.post(url, json=payload, timeout=30.0)
        resp.raise_for_status()
        text = resp.json().get("message", {}).get("content", "")
        return limit_sentences(text, settings.RESPONSE_MAX_SENTENCES)

    raise ValueError(f"Unsupported LLM_PROVIDER: {settings.LLM_PROVIDER}")


def _split_sentences(text: str, max_sentences: int) -> list[str]:
    cleaned = text.strip()
    if not cleaned:
        return []
    parts = [s.strip() for s in re.split(r"(?<=[.!?])\s+", cleaned) if s.strip()]
    if not parts:
        return [cleaned]
    limit = max(1, max_sentences) if max_sentences > 0 else len(parts)
    return parts[:limit]


_TOTEM_SENTENCE_SPLIT_RE = re.compile(r"^(.*?(?:[.!?][*_\"')`]*?(?=\s|$)|\n+))(.*)$", re.DOTALL)


async def reset_totem_api_session(settings: Settings, session_id: str) -> None:
    """Reset the external Totem AI Facilitator session if reachable."""
    if not session_id:
        return
    url = f"{settings.TOTEM_API_BASE_URL.rstrip('/')}/api/reset"
    client = get_http_client()
    try:
        await client.post(url, json={"sessionId": session_id}, timeout=5.0)
    except Exception:
        pass


def _extract_matrix_speech(resposta: str) -> list[str]:
    """Extract spoken intro and Memora closing from a 4_cartao_final response, skipping the numbered card."""
    lines = (resposta or "").splitlines()
    spoken_lines: list[str] = []
    in_card = False
    seen_card = False
    for raw_line in lines:
        stripped = raw_line.strip()
        if not stripped:
            continue
        if "Matriz de Validação" in stripped or re.match(r"^[1-5]\.\s+", stripped):
            in_card = True
            seen_card = True
            continue
        if in_card:
            if stripped.startswith(("-", "*")) or re.match(r"^[1-5]\.\s+", stripped):
                continue
            in_card = False
        spoken_lines.append(stripped)

    if not seen_card:
        return ["Pronto! Montei a sua Matriz de Validação na tela para você conferir."]

    cleaned = clean_text_for_tts(" ".join(spoken_lines))
    parts = _split_sentences(cleaned, 0)
    return parts or ["Pronto! Montei a sua Matriz de Validação na tela para você conferir."]


async def _stream_totem_api_sentences(
    user_text: str,
    settings: Settings,
    session_id: str,
    on_event: EmitFn | None = None,
) -> AsyncIterator[str]:
    url = f"{settings.TOTEM_API_BASE_URL.rstrip('/')}/api/chat/stream"
    payload = {
        "sessionId": session_id,
        "message": user_text,
        "tts_enabled": False,
    }
    client = get_http_client()
    buffer = ""
    pending_prefix = ""
    yielded_any = False
    is_matrix_turn = False
    current_event = "message"

    async with client.stream(
        "POST",
        url,
        json=payload,
        timeout=settings.TOTEM_API_TIMEOUT_S,
    ) as resp:
        resp.raise_for_status()
        async for line in resp.aiter_lines():
            if line == "":
                current_event = "message"
                continue
            if line.startswith("event:"):
                current_event = line[6:].strip()
                continue
            if not line.startswith("data:"):
                continue

            data_str = line[5:].strip()
            if not data_str or data_str == "[DONE]":
                continue
            try:
                data = json.loads(data_str)
            except json.JSONDecodeError:
                continue

            if current_event == "error":
                raise RuntimeError(str(data.get("message", "Totem API error")))

            if current_event == "diag":
                if data.get("estagio") == "4_cartao_final":
                    is_matrix_turn = True
                if on_event is not None:
                    await on_event({"type": "diag", "data": data})
                continue

            if current_event == "token":
                if is_matrix_turn:
                    continue
                delta = data.get("delta") or ""
                if not delta:
                    continue
                buffer += delta
                while True:
                    match = _TOTEM_SENTENCE_SPLIT_RE.match(buffer.lstrip())
                    if not match:
                        break
                    raw_part = match.group(1)
                    rest = match.group(2) or ""
                    if not rest and raw_part[-1:] in ".!?":
                        break
                    cleaned = clean_text_for_tts(raw_part)
                    buffer = rest
                    if cleaned:
                        pending_prefix = (
                            f"{pending_prefix} {cleaned}".strip() if pending_prefix else cleaned
                        )
                        if len(pending_prefix) >= 45:
                            yielded_any = True
                            yield pending_prefix
                            pending_prefix = ""
            elif current_event == "done":
                matrix_delivered = bool(
                    is_matrix_turn
                    or data.get("matriz_entregue")
                    or data.get("estagio_atual") == "4_cartao_final"
                )
                if on_event is not None and matrix_delivered:
                    await on_event({"type": "matrix", "data": data})
                if is_matrix_turn:
                    yielded_any = True
                    for part in _extract_matrix_speech(str(data.get("resposta", ""))):
                        yield part
                    return
                if not yielded_any and not pending_prefix and not buffer.strip():
                    fallback_text = clean_text_for_tts(str(data.get("resposta", "")))
                    for part in _split_sentences(fallback_text, 0):
                        yielded_any = True
                        yield part

    if is_matrix_turn:
        if not yielded_any:
            yield "Pronto! Montei a sua Matriz de Validação na tela para você conferir."
        return

    tail = clean_text_for_tts(buffer)
    final_tail = f"{pending_prefix} {tail}".strip() if pending_prefix else tail
    if final_tail:
        yield final_tail


_N8N_MATRIX_ITEM_RE = re.compile(r"^\s*(\d+)\.\s*\*\*([^*]+?)\*\*:?\s*(.+)$")


async def _call_n8n_webhook(
    user_text: str,
    settings: Settings,
    session_id: str,
) -> dict[str, Any]:
    url = settings.N8N_WEBHOOK_URL.strip()
    if not url:
        raise ValueError("N8N_WEBHOOK_URL is required when LLM_PROVIDER=n8n")
    payload = {
        "sessionId": session_id,
        "message": user_text,
        "chatInput": user_text,
    }
    client = get_http_client()
    resp = await client.post(url, json=payload, timeout=settings.N8N_TIMEOUT_S)
    resp.raise_for_status()
    raw = resp.json()
    if isinstance(raw, list) and raw:
        raw = raw[0]
    return raw if isinstance(raw, dict) else {"resposta": str(raw)}


def _parse_n8n_matrix_items(text: str) -> list[list[str]]:
    items: list[list[str]] = []
    for line in text.splitlines():
        m = _N8N_MATRIX_ITEM_RE.match(line)
        if m:
            num, title, body = m.group(1), m.group(2).strip().rstrip(":"), m.group(3).strip()
            items.append([f"{num}. {title}", body])
    return items


async def _stream_n8n_sentences(
    user_text: str,
    settings: Settings,
    session_id: str,
    on_event: EmitFn | None = None,
) -> AsyncIterator[str]:
    data = await _call_n8n_webhook(user_text, settings, session_id)
    resposta = str(data.get("resposta") or data.get("output") or "").strip()
    estagio_raw = str(data.get("estagio_atual") or "0_saudacao").strip()
    nome_usuario = str(data.get("nome_usuario") or "").strip()
    setor_usuario = str(data.get("setor_usuario") or "").strip()

    is_matrix = estagio_raw == "5_matriz_final" or "Matriz de Validação" in resposta
    diag_stage = "4_cartao_final" if is_matrix else estagio_raw

    if on_event is not None:
        await on_event(
            {
                "type": "diag",
                "data": {
                    "estagio": diag_stage,
                    "nome_usuario": nome_usuario,
                    "setor_usuario": setor_usuario,
                },
            }
        )

    if is_matrix:
        items = _parse_n8n_matrix_items(resposta)
        if on_event is not None:
            await on_event(
                {
                    "type": "matrix",
                    "data": {
                        "resposta": resposta,
                        "estagio_atual": estagio_raw,
                        "nome_usuario": nome_usuario,
                        "setor_usuario": setor_usuario,
                        "matriz_entregue": True,
                        "items": items,
                    },
                }
            )
        for sentence in _extract_matrix_spoken_sentences(resposta):
            yield sentence
        return

    max_sentences = max(1, settings.RESPONSE_MAX_SENTENCES) if settings.RESPONSE_MAX_SENTENCES > 0 else 10
    cleaned = clean_text_for_tts(resposta)
    for sentence in _split_sentences(cleaned, max_sentences):
        yield sentence


async def stream_llm_sentences(
    user_text: str,
    settings: Settings,
    session_id: str = "sessao-padrao-totem",
    on_event: EmitFn | None = None,
) -> AsyncIterator[str]:
    """Stream complete sentences from LLM as soon as each sentence closes."""
    provider = settings.LLM_PROVIDER.lower()
    max_sentences = max(1, settings.RESPONSE_MAX_SENTENCES) if settings.RESPONSE_MAX_SENTENCES > 0 else 10

    if provider == "totem_api":
        async for sentence in _stream_totem_api_sentences(
            user_text, settings, session_id, on_event=on_event
        ):
            yield sentence
        return

    if provider == "n8n":
        async for sentence in _stream_n8n_sentences(
            user_text, settings, session_id, on_event=on_event
        ):
            yield sentence
        return

    if provider not in ("openai", "groq"):
        reply = await generate_llm_reply(user_text, settings, session_id=session_id)
        for sentence in _split_sentences(reply, max_sentences):
            yield sentence
        return

    is_groq = provider == "groq"
    api_key = settings.GROQ_API_KEY if is_groq else settings.OPENAI_API_KEY
    if not api_key:
        key_name = "GROQ_API_KEY" if is_groq else "OPENAI_API_KEY"
        raise ValueError(f"{key_name} is required when LLM_PROVIDER={provider}")

    url = (
        "https://api.groq.com/openai/v1/chat/completions"
        if is_groq
        else "https://api.openai.com/v1/chat/completions"
    )
    model = (settings.GROQ_LLM_MODEL or "openai/gpt-oss-20b") if is_groq else "gpt-4o-mini"
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": settings.SYSTEM_PROMPT},
            {"role": "user", "content": user_text},
        ],
        "max_tokens": 300,
        "stream": True,
    }

    client = get_http_client()
    buffer = ""
    emitted_count = 0

    async with client.stream(
        "POST",
        url,
        headers={"Authorization": f"Bearer {api_key}"},
        json=payload,
        timeout=20.0,
    ) as resp:
        resp.raise_for_status()
        async for line in resp.aiter_lines():
            if not line or not line.startswith("data:"):
                continue
            data_str = line[5:].strip()
            if data_str == "[DONE]":
                break
            try:
                chunk_json = json.loads(data_str)
            except json.JSONDecodeError:
                continue
            choices = chunk_json.get("choices") or []
            if not choices:
                continue
            delta = choices[0].get("delta") or {}
            token = delta.get("content") or ""
            if not token:
                continue

            buffer += token
            while emitted_count < max_sentences:
                match = _SENTENCE_END_RE.match(buffer.lstrip())
                if not match:
                    break
                sentence = match.group(1).strip()
                rest = match.group(2) or ""
                # Wait for at least a space or extra char after punctuation unless we already hit max_sentences
                if not rest and len(sentence) < 4:
                    break
                if sentence:
                    emitted_count += 1
                    yield sentence
                buffer = rest
                if emitted_count >= max_sentences:
                    return

    tail = buffer.strip()
    if tail and emitted_count < max_sentences:
        yield tail


def _resolve_model_path(path_str: str) -> Path:
    path = Path(path_str)
    if path.is_absolute():
        return path
    return ROOT_DIR / path


def _get_kokoro(settings: Settings) -> Any:
    model_path = _resolve_model_path(settings.KOKORO_MODEL_PATH)
    voices_path = _resolve_model_path(settings.KOKORO_VOICES_PATH)
    if not model_path.exists():
        raise FileNotFoundError(
            f"Kokoro model file not found at {model_path}. Download kokoro-v1.0.int8.onnx first."
        )
    if not voices_path.exists():
        raise FileNotFoundError(
            f"Kokoro voices file not found at {voices_path}. Download voices-v1.0.bin first."
        )
    cache_key = (str(model_path), str(voices_path))
    instance = _kokoro_cache.get(cache_key)
    if instance is None:
        from kokoro_onnx import Kokoro

        instance = Kokoro(str(model_path), str(voices_path))
        _kokoro_cache[cache_key] = instance
    return instance


def _samples_to_wav_bytes(samples: Any, sample_rate: int) -> bytes:
    import numpy as np

    arr = np.asarray(samples, dtype=np.float32)
    arr = np.clip(arr, -1.0, 1.0)
    pcm16 = (arr * 32767.0).astype(np.int16)
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wav_file:
        wav_file.setnchannels(1)
        wav_file.setsampwidth(2)
        wav_file.setframerate(int(sample_rate))
        wav_file.writeframes(pcm16.tobytes())
    return buf.getvalue()


def _resolve_kokoro_voice(kokoro: Any, voice_spec: str) -> Any:
    """Resolve a Kokoro voice name or weighted blend (e.g. 'pf_dora:0.65+af_bella:0.35')."""
    spec = (voice_spec or "pf_dora").strip()
    if "+" not in spec and ":" not in spec:
        return spec
    parts = [p.strip() for p in spec.split("+") if p.strip()]
    blended = None
    total_weight = 0.0
    for part in parts:
        if ":" in part:
            name, raw_w = part.split(":", 1)
            weight = float(raw_w.strip())
        else:
            name, weight = part, 1.0
        style = kokoro.get_voice_style(name.strip())
        blended = style * weight if blended is None else blended + style * weight
        total_weight += weight
    if blended is None or total_weight <= 0:
        return "pf_dora"
    return blended / total_weight


async def synthesize_kokoro_tts(text: str, settings: Settings) -> tuple[bytes, str]:
    """Synthesize speech locally using Kokoro-82M ONNX and return 16-bit PCM WAV bytes."""

    def _run() -> bytes:
        kokoro = _get_kokoro(settings)
        speed = max(0.5, min(2.0, float(settings.TTS_RATE)))
        voice = _resolve_kokoro_voice(kokoro, settings.KOKORO_VOICE)
        samples, sample_rate = kokoro.create(
            text,
            voice=voice,
            speed=speed,
            lang=settings.KOKORO_LANG or "pt-br",
        )
        return _samples_to_wav_bytes(samples, sample_rate)

    wav_bytes = await asyncio.to_thread(_run)
    return wav_bytes, "wav"


def _get_piper(settings: Settings) -> Any:
    model_path = _resolve_model_path(settings.PIPER_MODEL_PATH)
    if not model_path.exists():
        raise FileNotFoundError(
            f"Piper model file not found at {model_path}. Download pt_BR-faber-medium.onnx first."
        )
    cache_key = str(model_path)
    instance = _piper_cache.get(cache_key)
    if instance is None:
        from piper import PiperVoice

        instance = PiperVoice.load(str(model_path))
        _piper_cache[cache_key] = instance
    return instance


async def synthesize_piper_tts(text: str, settings: Settings) -> tuple[bytes, str]:
    """Synthesize speech locally using Piper ONNX and return 16-bit PCM WAV bytes."""

    def _run() -> bytes:
        voice = _get_piper(settings)
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wav_file:
            voice.synthesize_wav(text, wav_file)
        return buf.getvalue()

    wav_bytes = await asyncio.to_thread(_run)
    return wav_bytes, "wav"


def _get_qwen3_tts(settings: Settings) -> Any:
    model_id = (settings.QWEN3_TTS_MODEL or "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice").strip()
    instance = _qwen3_tts_cache.get(model_id)
    if instance is None:
        import torch
        from qwen_tts import Qwen3TTSModel

        use_cuda = torch.cuda.is_available()
        device = "cuda:0" if use_cuda else "cpu"
        dtype = torch.float16 if use_cuda else torch.float32
        instance = Qwen3TTSModel.from_pretrained(model_id, device_map=device, dtype=dtype)
        _qwen3_tts_cache[model_id] = instance
    return instance


async def synthesize_qwen3_tts(text: str, settings: Settings) -> tuple[bytes, str]:
    """Synthesize speech locally using Qwen3-TTS and return 16-bit PCM WAV bytes."""

    def _run() -> bytes:
        model = _get_qwen3_tts(settings)
        speaker = (settings.QWEN3_TTS_SPEAKER or "serena").strip()
        language = (settings.QWEN3_TTS_LANGUAGE or "Portuguese").strip()
        wavs, sample_rate = model.generate_custom_voice(
            text=text,
            language=language,
            speaker=speaker,
        )
        samples = wavs[0] if isinstance(wavs, list) else wavs
        return _samples_to_wav_bytes(samples, sample_rate)

    wav_bytes = await asyncio.to_thread(_run)
    return wav_bytes, "wav"


def _get_mms_tts(model_id: str = "facebook/mms-tts-por") -> tuple[Any, Any]:
    cached = _mms_tts_cache.get(model_id)
    if cached is None:
        from transformers import AutoTokenizer, VitsModel

        tok = AutoTokenizer.from_pretrained(model_id)
        mod = VitsModel.from_pretrained(model_id)
        mod.eval()
        cached = (tok, mod)
        _mms_tts_cache[model_id] = cached
    return cached


async def synthesize_mms_tts(text: str, settings: Settings) -> tuple[bytes, str]:
    """Synthesize speech locally using Meta MMS-TTS (Portuguese) on CPU."""

    def _run() -> bytes:
        import torch

        tok, mod = _get_mms_tts("facebook/mms-tts-por")
        inputs = tok(text, return_tensors="pt")
        with torch.no_grad():
            waveform = mod(**inputs).waveform[0].cpu().numpy()
        return _samples_to_wav_bytes(waveform, int(mod.config.sampling_rate))

    wav_bytes = await asyncio.to_thread(_run)
    return wav_bytes, "wav"


def _get_tiny_voca() -> Any:
    global _tiny_voca_cache
    if _tiny_voca_cache is None:
        import sys

        model_dir = str((ROOT_DIR / "backend" / "models" / "tiny-voca-ptbr").resolve())
        if model_dir not in sys.path:
            sys.path.insert(0, model_dir)
        from tiny_voca_ptbr import MODEL, Voice

        _tiny_voca_cache = Voice(MODEL, threads=4)
    return _tiny_voca_cache


async def synthesize_tiny_voca(text: str, settings: Settings) -> tuple[bytes, str]:
    """Synthesize speech locally using Haple/tiny-voca-ptbr-kokoro on CPU."""

    def _run() -> bytes:
        voice = _get_tiny_voca()
        speed = max(0.6, min(1.8, float(settings.TTS_RATE)))
        wave_arr, _ = voice.speak(text, "F", speed=speed)
        return _samples_to_wav_bytes(wave_arr, int(voice.sample_rate))

    wav_bytes = await asyncio.to_thread(_run)
    return wav_bytes, "wav"


async def synthesize_tts(
    text: str,
    settings: Settings,
    previous_text: str = "",
) -> tuple[bytes, str]:
    """Synthesize speech audio bytes + format using configured TTS_PROVIDER."""
    provider = settings.TTS_PROVIDER.lower()
    if provider == "mock":
        return synthesize_modulated_wav(text, sample_rate=DEFAULT_SAMPLE_RATE, tts_rate=settings.TTS_RATE), "wav"

    if provider == "edge_tts":
        return await synthesize_edge_tts(
            text=text,
            voice=settings.MOCK_TTS_VOICE,
            tts_rate=settings.TTS_RATE,
        )

    if provider == "openai_tts":
        if not settings.OPENAI_API_KEY:
            raise ValueError("OPENAI_API_KEY is required when TTS_PROVIDER=openai_tts")
        url = "https://api.openai.com/v1/audio/speech"
        payload = {
            "model": "gpt-4o-mini-tts",
            "voice": "alloy",
            "input": text,
            "response_format": "mp3",
            "speed": max(0.25, min(4.0, settings.TTS_RATE)),
        }
        client = get_http_client()
        resp = await client.post(
            url,
            headers={"Authorization": f"Bearer {settings.OPENAI_API_KEY}"},
            json=payload,
        )
        resp.raise_for_status()
        return resp.content, "mp3"

    if provider == "elevenlabs":
        api_keys = list(
            dict.fromkeys(
                k.strip()
                for k in (settings.ELEVENLABS_API_KEY, settings.ELEVENLABS_API_KEY_FALLBACK)
                if k and k.strip()
            )
        )
        if not api_keys:
            raise ValueError("ELEVENLABS_API_KEY is required when TTS_PROVIDER=elevenlabs")
        voice_id = settings.ELEVENLABS_VOICE_ID or "EXAVITQu4vr4xnSDxMaL"
        model_id = settings.ELEVENLABS_MODEL_ID or "eleven_flash_v2_5"
        url = f"https://api.elevenlabs.io/v1/text-to-speech/{voice_id}"
        payload = {
            "text": text,
            "model_id": model_id,
            "language_code": "pt",
            "voice_settings": {
                "stability": settings.TTS_STABILITY,
                "similarity_boost": 0.75,
                "speed": max(0.7, min(1.2, float(settings.TTS_RATE))),
            },
        }
        if previous_text:
            payload["previous_text"] = previous_text
        client = get_http_client()
        last_resp: httpx.Response | None = None
        last_exc: Exception | None = None
        async with _get_elevenlabs_semaphore():
            for idx, api_key in enumerate(api_keys):
                try:
                    resp = await client.post(
                        url,
                        params={"output_format": "mp3_44100_128"},
                        headers={"xi-api-key": api_key, "Accept": "audio/mpeg"},
                        json=payload,
                    )
                    if resp.status_code == 429:
                        await asyncio.sleep(0.5)
                        resp = await client.post(
                            url,
                            params={"output_format": "mp3_44100_128"},
                            headers={"xi-api-key": api_key, "Accept": "audio/mpeg"},
                            json=payload,
                        )
                    if resp.is_success:
                        return resp.content, "mp3"
                    last_resp = resp
                    logger.warning(
                        "ElevenLabs TTS failed on key #%d (status=%s); %s",
                        idx + 1,
                        resp.status_code,
                        "trying fallback key" if idx + 1 < len(api_keys) else "no more keys",
                    )
                except httpx.HTTPError as exc:
                    last_exc = exc
                    logger.warning(
                        "ElevenLabs TTS request error on key #%d (%s); %s",
                        idx + 1,
                        exc,
                        "trying fallback key" if idx + 1 < len(api_keys) else "no more keys",
                    )
        if last_resp is not None:
            last_resp.raise_for_status()
        if last_exc is not None:
            raise last_exc
        raise RuntimeError("ElevenLabs TTS failed with no response")

    if provider == "kokoro":
        return await synthesize_kokoro_tts(text, settings)

    if provider == "piper":
        return await synthesize_piper_tts(text, settings)

    if provider == "qwen3_tts":
        return await synthesize_qwen3_tts(text, settings)

    if provider == "mms_tts":
        return await synthesize_mms_tts(text, settings)

    if provider == "tiny_voca":
        return await synthesize_tiny_voca(text, settings)

    raise ValueError(f"Unsupported TTS_PROVIDER: {settings.TTS_PROVIDER}")
