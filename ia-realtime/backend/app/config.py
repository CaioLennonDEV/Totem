"""Centralized configuration loading from root .env and safe frontend exposure."""

from pathlib import Path
from typing import Any

from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT_DIR = Path(__file__).resolve().parents[2]
ENV_FILE = ROOT_DIR / ".env"
LOGS_DIR = ROOT_DIR / "logs"


class Settings(BaseSettings):
    """Application settings loaded from environment variables and root .env."""

    model_config = SettingsConfigDict(
        env_file=ENV_FILE,
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    # Pipeline & providers
    VOICE_PIPELINE_MODE: str = "mock"
    STT_PROVIDER: str = "mock"
    LLM_PROVIDER: str = "mock"
    TTS_PROVIDER: str = "edge_tts"

    GEMINI_API_KEY: str = ""
    GEMINI_MODEL: str = "gemini-2.5-flash-native-audio-preview"
    OPENAI_API_KEY: str = ""
    OPENAI_REALTIME_MODEL: str = "gpt-4o-realtime-preview"
    GROQ_API_KEY: str = ""
    GROQ_LLM_MODEL: str = "openai/gpt-oss-20b"
    GROQ_STT_MODEL: str = "whisper-large-v3"
    ELEVENLABS_API_KEY: str = ""
    ELEVENLABS_API_KEY_FALLBACK: str = ""
    ELEVENLABS_VOICE_ID: str = "EXAVITQu4vr4xnSDxMaL"
    ELEVENLABS_MODEL_ID: str = "eleven_flash_v2_5"

    OLLAMA_BASE_URL: str = "http://127.0.0.1:11434"
    OLLAMA_MODEL: str = "llama3.2:3b"

    # External Totem AI Facilitator API (2totem-inovacao-fastapi)
    TOTEM_API_BASE_URL: str = "http://127.0.0.1:8001"
    TOTEM_API_SESSION_ID: str = ""
    TOTEM_API_TIMEOUT_S: float = 60.0

    # Timing & voice dynamics
    VAD_ENGINE: str = "browser"
    VAD_SILENCE_MS: int = 350
    VAD_THRESHOLD: float = 0.5
    TURN_DEBOUNCE_MS: int = 900
    TURN_HESITATION_MS: int = 2400

    WAKE_WORD_ENABLED: bool = False
    WAKE_WORD_PHRASE: str = "E aí Totem"

    BARGE_IN_ENABLED: bool = True
    BARGE_IN_SENSITIVITY: float = 0.6

    FILLER_ENABLED: bool = True
    FILLER_DELAY_MS: int = 700
    FILLER_PHRASES: str = "Só um segundinho...|Deixa eu ver aqui..."

    TTS_RATE: float = 1.05
    TTS_STABILITY: float = 0.5
    RESPONSE_MAX_SENTENCES: int = 2
    SYSTEM_PROMPT: str = (
        "Você é a Lari, da equipe de Inovação da Unimed. "
        "Conversa em português do Brasil de forma leve, humana, calorosa e espontânea, "
        "como uma colega simpática batendo papo ao vivo. "
        "Fale com naturalidade (use expressões faladas como 'tá', 'pra', 'né', 'legal', sem exageros), "
        "evite clichês robóticos como 'Como posso ajudá-lo hoje?' ou 'Estou à disposição' e termos como 'dor', 'dores' ou 'inovador(a)'. "
        "Nunca use listas, emojis ou formatação de texto, e responda em no máximo 2 frases curtas (até 35 palavras, exceto ao exibir a Matriz final). "
        "Quando sugerir 2 caminhos, dê opções bem diretas de 3 a 6 palavras cada. "
        "Se a fala do usuário vier confusa ou cortada pela transcrição de voz, confirme em 1 frase curta o que ele quis dizer antes de seguir. "
        "Sempre responda perguntas diretas do usuário (como qual é o próprio nome ou o seu nome) e nunca chute um nome ou dado se não tiver certeza — peça para confirmar caso não saiba. "
        "Se o usuário pedir para resetar, cancelar ou trocar a ideia (ex.: 'reseta a ideia', 'não é isso', 'muda de ideia'), descarte a ideia atual na hora e pergunte qual é a nova ideia."
    )

    MOCK_LATENCY_MS: int = 400
    MOCK_TTS_VOICE: str = "pt-BR-FranciscaNeural"

    # Kokoro-82M local TTS
    KOKORO_MODEL_PATH: str = "backend/models/kokoro/kokoro-v1.0.onnx"
    KOKORO_VOICES_PATH: str = "backend/models/kokoro/voices-v1.0.bin"
    KOKORO_VOICE: str = "pf_dora"
    KOKORO_LANG: str = "pt-br"

    # Piper local TTS
    PIPER_MODEL_PATH: str = "backend/models/piper/pt_BR-faber-medium.onnx"

    # Qwen3-TTS local
    QWEN3_TTS_MODEL: str = "Qwen/Qwen3-TTS-12Hz-0.6B-CustomVoice"
    QWEN3_TTS_SPEAKER: str = "serena"
    QWEN3_TTS_LANGUAGE: str = "Portuguese"

    # Frontend animations
    UI_ANIMATION_MODE: str = "particles"
    UI_BACKGROUND_COLOR: str = "#05070d"
    UI_SHOW_DEBUG_HUD: bool = True

    PARTICLES_COUNT: int = 320
    PARTICLES_BASE_SPEED: float = 0.6
    PARTICLES_VOICE_REACTIVITY: float = 3.5
    PARTICLES_SIZE_MIN: float = 1.5
    PARTICLES_SIZE_MAX: float = 4.0
    PARTICLES_LINK_DISTANCE: int = 110
    PARTICLES_COLOR_IDLE: str = "#4f8cff"
    PARTICLES_COLOR_LISTENING: str = "#22d3ee"
    PARTICLES_COLOR_THINKING: str = "#a855f7"
    PARTICLES_COLOR_SPEAKING: str = "#34d399"

    def filler_phrase_list(self) -> list[str]:
        """Return configured filler phrases split by pipe character."""
        return [phrase.strip() for phrase in self.FILLER_PHRASES.split("|") if phrase.strip()]

    def to_frontend_config(self) -> dict[str, Any]:
        """Return only safe, non-secret settings formatted for the frontend."""
        return {
            "voice": {
                "pipeline_mode": self.VOICE_PIPELINE_MODE,
                "stt_provider": self.STT_PROVIDER,
                "tts_provider": self.TTS_PROVIDER,
                "vad_engine": self.VAD_ENGINE,
                "vad_silence_ms": self.VAD_SILENCE_MS,
                "vad_threshold": self.VAD_THRESHOLD,
                "turn_debounce_ms": self.TURN_DEBOUNCE_MS,
                "turn_hesitation_ms": self.TURN_HESITATION_MS,
                "wake_word_enabled": self.WAKE_WORD_ENABLED,
                "wake_word_phrase": self.WAKE_WORD_PHRASE,
                "barge_in_enabled": self.BARGE_IN_ENABLED,
                "barge_in_sensitivity": self.BARGE_IN_SENSITIVITY,
                "filler_enabled": self.FILLER_ENABLED,
                "filler_delay_ms": self.FILLER_DELAY_MS,
                "tts_rate": self.TTS_RATE,
            },
            "ui": {
                "animation_mode": self.UI_ANIMATION_MODE,
                "background_color": self.UI_BACKGROUND_COLOR,
                "show_debug_hud": self.UI_SHOW_DEBUG_HUD,
                "particles": {
                    "count": self.PARTICLES_COUNT,
                    "base_speed": self.PARTICLES_BASE_SPEED,
                    "voice_reactivity": self.PARTICLES_VOICE_REACTIVITY,
                    "size_min": self.PARTICLES_SIZE_MIN,
                    "size_max": self.PARTICLES_SIZE_MAX,
                    "link_distance": self.PARTICLES_LINK_DISTANCE,
                    "colors": {
                        "idle": self.PARTICLES_COLOR_IDLE,
                        "listening": self.PARTICLES_COLOR_LISTENING,
                        "thinking": self.PARTICLES_COLOR_THINKING,
                        "speaking": self.PARTICLES_COLOR_SPEAKING,
                    },
                },
            },
        }


_runtime_tts_provider: str | None = None


def set_runtime_tts_provider(provider: str) -> None:
    """Override TTS_PROVIDER in memory for subsequent Settings lookups."""
    global _runtime_tts_provider
    _runtime_tts_provider = provider.strip().lower()


def get_settings() -> Settings:
    """Create a Settings instance reflecting current environment and .env values."""
    settings = Settings()
    if _runtime_tts_provider:
        settings.TTS_PROVIDER = _runtime_tts_provider
    return settings
