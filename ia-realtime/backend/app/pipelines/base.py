"""Base abstractions for configurable voice pipelines."""

from abc import ABC, abstractmethod
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

EmitFn = Callable[[dict[str, Any]], Awaitable[None]]


@dataclass
class TurnMetrics:
    """Latency metrics captured for a single conversational turn."""

    ttfa_ms: float
    stt_ms: float
    llm_ms: float
    tts_ms: float
    pipeline_mode: str

    def to_event(self) -> dict[str, Any]:
        """Serialize metrics as a WebSocket metrics payload."""
        return {
            "type": "metrics",
            "ttfa_ms": round(self.ttfa_ms, 2),
            "stt_ms": round(self.stt_ms, 2),
            "llm_ms": round(self.llm_ms, 2),
            "tts_ms": round(self.tts_ms, 2),
            "pipeline_mode": self.pipeline_mode,
        }


class VoicePipeline(ABC):
    """Abstract interface implemented by all voice pipeline modes."""

    @abstractmethod
    async def start_session(self, emit: EmitFn) -> None:
        """Initialize pipeline resources for a new WebSocket session."""

    @abstractmethod
    async def process_audio_chunk(self, audio_bytes: bytes, emit: EmitFn) -> None:
        """Handle an incoming raw or encoded audio chunk from the client."""

    async def process_audio_end(self, emit: EmitFn) -> None:
        """Finalize buffered audio input for turn-based pipelines."""
        return None

    @abstractmethod
    async def process_text_input(self, text: str, emit: EmitFn) -> None:
        """Handle a direct text input turn and emit audio + state + metrics."""

    @abstractmethod
    async def interrupt(self, emit: EmitFn) -> None:
        """Cancel or reset active generation/playback (barge-in)."""

    @abstractmethod
    async def close(self) -> None:
        """Release any open network connections or session buffers."""
