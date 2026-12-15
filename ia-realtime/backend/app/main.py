"""FastAPI + WebSocket entrypoint for Totem Interativo em Tempo Real."""

from __future__ import annotations

import asyncio
import base64
import contextlib
import json
import uuid
from datetime import datetime, timezone
from typing import Any

from fastapi import FastAPI, HTTPException, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

from app.config import LOGS_DIR, ROOT_DIR, get_settings, set_runtime_tts_provider
from app.pipelines.factory import create_pipeline
from app.pipelines.providers import reset_totem_api_session

VALID_STATES = {"idle", "listening", "thinking", "speaking"}
VALID_TTS_PROVIDERS = {"elevenlabs", "piper", "kokoro", "qwen3_tts", "mms_tts", "tiny_voca"}

app = FastAPI(
    title="Totem Interativo em Tempo Real",
    version="0.1.0",
    description="Configurable low-latency voice totem backend (FastAPI + WebSocket).",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _append_benchmark_log(event: dict[str, Any]) -> None:
    """Append a turn metrics record as JSONL to logs/benchmark.jsonl."""
    LOGS_DIR.mkdir(parents=True, exist_ok=True)
    record = {
        "timestamp": datetime.now(timezone.utc).isoformat(),
        "ttfa_ms": event.get("ttfa_ms"),
        "stt_ms": event.get("stt_ms"),
        "llm_ms": event.get("llm_ms"),
        "tts_ms": event.get("tts_ms"),
        "pipeline_mode": event.get("pipeline_mode"),
    }
    log_path = LOGS_DIR / "benchmark.jsonl"
    with log_path.open("a", encoding="utf-8") as fp:
        fp.write(json.dumps(record, ensure_ascii=False) + "\n")


@app.get("/api/health")
async def health_check() -> dict[str, str]:
    """Return service health and active voice pipeline mode."""
    settings = get_settings()
    return {
        "status": "ok",
        "pipeline_mode": settings.VOICE_PIPELINE_MODE,
    }


@app.get("/api/config")
async def frontend_config() -> dict[str, Any]:
    """Return safe non-secret voice, timing, and UI animation settings."""
    return get_settings().to_frontend_config()


def _read_totem_api_env() -> dict[str, str]:
    """Read only non-secret model/provider keys from sibling 2totem-inovacao-fastapi/.env."""
    env_path = ROOT_DIR.parent / "api-fastapi" / ".env"
    if not env_path.exists():
        env_path = ROOT_DIR.parent / "2totem-inovacao-fastapi" / ".env"
    if not env_path.exists():
        return {}
    try:
        from dotenv import dotenv_values

        raw = dotenv_values(env_path)
        allowed = ("LLM_PROVIDER", "GROQ_MODEL", "GROQ_JUIZ_MODEL", "OLLAMA_MODEL", "LITELLM_MODEL")
        return {k: str(raw[k]) for k in allowed if raw.get(k)}
    except Exception:
        return {}


@app.post("/api/tts-provider")
async def update_tts_provider(body: dict[str, Any]) -> dict[str, Any]:
    """Switch active TTS provider at runtime between elevenlabs, piper, and kokoro."""
    provider = str(body.get("provider", "")).strip().lower()
    if provider not in VALID_TTS_PROVIDERS:
        raise HTTPException(status_code=400, detail=f"Invalid TTS provider: {provider}")
    set_runtime_tts_provider(provider)
    return {"ok": True, "tts_provider": provider}


@app.get("/api/ai-info")
async def ai_info() -> dict[str, Any]:
    """Return a structured, non-secret summary of active STT, LLM, TTS, and turn-taking stack."""
    settings = get_settings()
    stt_p = settings.STT_PROVIDER.lower()
    if stt_p == "browser_speech":
        stt_info = {"provider": "browser_speech", "hosting": "Local (Navegador)", "detail": "Web Speech API nativa (pt-BR)"}
    elif stt_p == "groq_whisper":
        stt_info = {"provider": "groq_whisper", "hosting": "API Externa (Groq)", "detail": settings.GROQ_STT_MODEL}
    elif stt_p == "openai_whisper":
        stt_info = {"provider": "openai_whisper", "hosting": "API Externa (OpenAI)", "detail": "whisper-1"}
    else:
        stt_info = {"provider": settings.STT_PROVIDER, "hosting": "Local / Mock", "detail": stt_p}

    llm_p = settings.LLM_PROVIDER.lower()
    if llm_p == "totem_api":
        ext = _read_totem_api_env()
        ext_provider = ext.get("LLM_PROVIDER", "groq").lower()
        if ext_provider == "groq":
            ext_host = "API Externa (Groq via 2totem-inovacao-fastapi)"
            ext_model = ext.get("GROQ_MODEL", "qwen/qwen3.8-27b")
            ext_juiz = ext.get("GROQ_JUIZ_MODEL", ext_model)
            detail = f"Mentor/Arquiteto: {ext_model} | Juiz: {ext_juiz}"
        elif ext_provider == "ollama":
            ext_host = "Local (Ollama via 2totem-inovacao-fastapi)"
            detail = ext.get("OLLAMA_MODEL", "llama3")
        elif ext_provider == "litellm":
            ext_host = "Servidor Interno (LiteLLM via 2totem-inovacao-fastapi)"
            detail = ext.get("LITELLM_MODEL", "litellm")
        else:
            ext_host = f"{ext_provider} (via 2totem-inovacao-fastapi)"
            detail = ext_provider
        llm_info = {
            "provider": "totem_api",
            "hosting": ext_host,
            "detail": detail,
            "endpoint": settings.TOTEM_API_BASE_URL,
        }
    elif llm_p == "n8n":
        llm_info = {
            "provider": "n8n",
            "hosting": "Workflow Externo (n8n Unimed · Gemini 2.5 Flash)",
            "detail": "Juiz + Mentor/Arquiteto/Fechamento via Webhook",
            "endpoint": settings.N8N_WEBHOOK_URL,
        }
    elif llm_p == "groq":
        llm_info = {"provider": "groq", "hosting": "API Externa (Groq)", "detail": settings.GROQ_LLM_MODEL, "endpoint": "api.groq.com"}
    elif llm_p == "ollama":
        llm_info = {"provider": "ollama", "hosting": "Local (Ollama)", "detail": settings.OLLAMA_MODEL, "endpoint": settings.OLLAMA_BASE_URL}
    else:
        llm_info = {"provider": settings.LLM_PROVIDER, "hosting": "Configurado", "detail": settings.LLM_PROVIDER, "endpoint": "local"}

    tts_p = settings.TTS_PROVIDER.lower()
    if tts_p == "elevenlabs":
        tts_info = {"provider": "elevenlabs", "hosting": "API Externa (ElevenLabs)", "detail": f"{settings.ELEVENLABS_MODEL_ID} · voz {settings.ELEVENLABS_VOICE_ID}"}
    elif tts_p == "piper":
        tts_info = {"provider": "piper", "hosting": "Local (CPU / ONNX)", "detail": settings.PIPER_MODEL_PATH.split("/")[-1]}
    elif tts_p == "kokoro":
        tts_info = {"provider": "kokoro", "hosting": "Local (CPU / ONNX)", "detail": f"{settings.KOKORO_VOICE} ({settings.KOKORO_LANG})"}
    elif tts_p == "qwen3_tts":
        tts_info = {"provider": "qwen3_tts", "hosting": "Local (PyTorch)", "detail": f"{settings.QWEN3_TTS_MODEL.split('/')[-1]} · {settings.QWEN3_TTS_SPEAKER}"}
    elif tts_p == "mms_tts":
        tts_info = {"provider": "mms_tts", "hosting": "Local (CPU / Meta MMS)", "detail": "facebook/mms-tts-por (pt-BR)"}
    elif tts_p == "tiny_voca":
        tts_info = {"provider": "tiny_voca", "hosting": "Local (CPU / ONNX)", "detail": "Haple/tiny-voca-ptbr-kokoro (F)"}
    elif tts_p == "edge_tts":
        tts_info = {"provider": "edge_tts", "hosting": "API Gratuita (Microsoft Edge)", "detail": settings.MOCK_TTS_VOICE}
    elif tts_p == "browser_tts":
        tts_info = {"provider": "browser_tts", "hosting": "Local (Navegador / 0 ms)", "detail": "SpeechSynthesis nativa do dispositivo"}
    else:
        tts_info = {"provider": settings.TTS_PROVIDER, "hosting": "Local / Outro", "detail": tts_p}

    return {
        "pipeline_mode": settings.VOICE_PIPELINE_MODE,
        "stt": stt_info,
        "llm": llm_info,
        "tts": tts_info,
        "turn_taking": {
            "vad_engine": settings.VAD_ENGINE,
            "vad_silence_ms": settings.VAD_SILENCE_MS,
            "turn_debounce_ms": settings.TURN_DEBOUNCE_MS,
            "turn_hesitation_ms": settings.TURN_HESITATION_MS,
            "barge_in_enabled": settings.BARGE_IN_ENABLED,
            "filler_enabled": settings.FILLER_ENABLED,
            "tts_rate": settings.TTS_RATE,
        },
    }


@app.websocket("/ws/totem")
async def totem_websocket(websocket: WebSocket) -> None:
    """Bidirectional WebSocket session driving voice turns and totem UI states."""
    await websocket.accept()
    settings = get_settings()
    send_lock = asyncio.Lock()
    active_turn_task: asyncio.Task[None] | None = None
    closed = False

    async def emit(event: dict[str, Any]) -> None:
        if closed:
            return
        if event.get("type") == "metrics":
            with contextlib.suppress(Exception):
                _append_benchmark_log(event)
        async with send_lock:
            if not closed:
                await websocket.send_json(event)

    try:
        pipeline = create_pipeline(settings)
    except Exception as exc:
        await emit({"type": "error", "message": str(exc)})
        await websocket.close(code=1011)
        return

    async def _cancel_active_turn() -> None:
        nonlocal active_turn_task
        if active_turn_task is not None and not active_turn_task.done():
            active_turn_task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await active_turn_task
        active_turn_task = None

    def _spawn_turn(coro: Any) -> None:
        nonlocal active_turn_task
        active_turn_task = asyncio.create_task(coro)

    try:
        await pipeline.start_session(emit)

        while True:
            raw_msg = await websocket.receive_text()
            try:
                msg = json.loads(raw_msg)
            except json.JSONDecodeError:
                await emit({"type": "error", "message": "Invalid JSON message."})
                continue

            msg_type = msg.get("type")

            if msg_type == "text_input":
                text = str(msg.get("text", "")).strip()
                if not text:
                    await emit({"type": "error", "message": "Empty text_input received."})
                    continue
                await _cancel_active_turn()
                _spawn_turn(pipeline.process_text_input(text, emit))

            elif msg_type == "audio_chunk":
                encoded = msg.get("data", "")
                try:
                    audio_bytes = base64.b64decode(encoded, validate=True)
                except Exception:
                    await emit({"type": "error", "message": "Invalid base64 audio_chunk data."})
                    continue
                await pipeline.process_audio_chunk(audio_bytes, emit)

            elif msg_type == "audio_end":
                await _cancel_active_turn()
                _spawn_turn(pipeline.process_audio_end(emit))

            elif msg_type == "interrupt":
                await _cancel_active_turn()
                await pipeline.interrupt(emit)

            elif msg_type == "reset":
                await _cancel_active_turn()
                await pipeline.interrupt(emit)
                if settings.LLM_PROVIDER.lower() == "totem_api":
                    session_id = getattr(pipeline, "session_id", "")
                    await reset_totem_api_session(settings, session_id)
                elif settings.LLM_PROVIDER.lower() == "n8n" and hasattr(pipeline, "session_id"):
                    setattr(pipeline, "session_id", f"totem-{uuid.uuid4().hex[:8]}")
                await emit({"type": "diag", "data": {"estagio": "0_chegada"}})
                await emit({"type": "state", "state": "idle"})

            elif msg_type == "state_hint":
                hinted = str(msg.get("state", "")).strip().lower()
                if hinted in VALID_STATES:
                    await emit({"type": "state", "state": hinted})
                else:
                    await emit({"type": "error", "message": f"Invalid state_hint: {hinted}"})

            elif msg_type == "set_tts_provider":
                provider = str(msg.get("provider", "")).strip().lower()
                if provider in VALID_TTS_PROVIDERS:
                    settings.TTS_PROVIDER = provider
                    set_runtime_tts_provider(provider)
                else:
                    await emit({"type": "error", "message": f"Invalid TTS provider: {provider}"})

            else:
                await emit({"type": "error", "message": f"Unknown message type: {msg_type}"})

    except WebSocketDisconnect:
        pass
    except Exception as exc:
        with contextlib.suppress(Exception):
            await emit({"type": "error", "message": f"WebSocket error: {exc}"})
    finally:
        closed = True
        await _cancel_active_turn()
        with contextlib.suppress(Exception):
            await pipeline.close()
