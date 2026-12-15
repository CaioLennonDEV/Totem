"""Factory selecting the active VoicePipeline from VOICE_PIPELINE_MODE."""

from app.config import Settings
from app.pipelines.base import VoicePipeline
from app.pipelines.cascade_pipeline import CascadeVoicePipeline
from app.pipelines.mock_pipeline import MockVoicePipeline
from app.pipelines.realtime_gemini_pipeline import RealtimeGeminiPipeline
from app.pipelines.realtime_openai_pipeline import RealtimeOpenAIPipeline
from app.pipelines.streaming_pipeline import StreamingChunkVoicePipeline


def create_pipeline(settings: Settings) -> VoicePipeline:
    """Instantiate the configured voice pipeline implementation."""
    mode = settings.VOICE_PIPELINE_MODE.strip().lower()
    if mode == "mock":
        return MockVoicePipeline(settings)
    if mode in ("cascade", "local"):
        return CascadeVoicePipeline(settings)
    if mode == "streaming_chunks":
        return StreamingChunkVoicePipeline(settings)
    if mode == "realtime_gemini":
        return RealtimeGeminiPipeline(settings)
    if mode == "realtime_openai":
        return RealtimeOpenAIPipeline(settings)
    raise ValueError(
        f"Unsupported VOICE_PIPELINE_MODE '{settings.VOICE_PIPELINE_MODE}'. "
        "Valid options: mock, realtime_gemini, realtime_openai, streaming_chunks, cascade, local."
    )
