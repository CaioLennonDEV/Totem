# Totem Interativo em Tempo Real

Protótipo configurável de **totem interativo por voz em tempo real** com arquitetura desacoplada:

- **Backend (`backend/`)**: FastAPI + WebSocket (`/ws/totem`) com pipelines de voz intercambiáveis via `.env` e endpoint `/api/config` para expor apenas configurações seguras ao frontend.
- **Frontend (`frontend/`)**: Vite + TypeScript com renderizador de partículas em Canvas 2D reativo ao áudio em tempo real via Web Audio API (`AnalyserNode`) e VAD/barge-in no navegador.

---

## Configuração via `.env`

Copie `.env.example` para `.env` na raiz do projeto (o `.env` inicial já vem pronto com `VOICE_PIPELINE_MODE=mock`):

### 1. Pipeline e Provedores
| Variável | Opções | Descrição |
|---|---|---|
| `VOICE_PIPELINE_MODE` | `mock` \| `realtime_gemini` \| `realtime_openai` \| `streaming_chunks` \| `cascade` \| `local` | Seleciona a arquitetura do pipeline de voz. |
| `STT_PROVIDER` | `groq_whisper` \| `faster_whisper` \| `openai_whisper` \| `mock` | Provedor de transcrição (usado em `cascade`, `streaming_chunks` e `local`). |
| `LLM_PROVIDER` | `gemini` \| `openai` \| `groq` \| `ollama` \| `mock` | Provedor de modelo de linguagem. |
| `TTS_PROVIDER` | `edge_tts` \| `elevenlabs` \| `openai_tts` \| `kokoro` \| `piper` \| `mock` | Provedor de síntese de voz. |
| `GEMINI_API_KEY`, `OPENAI_API_KEY`, `GROQ_API_KEY`, `ELEVENLABS_API_KEY` | string | Chaves de API (mantidas apenas no backend; nunca expostas em `/api/config`). |
| `GEMINI_MODEL`, `OPENAI_REALTIME_MODEL`, `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | string | Modelos e endpoint local do Ollama. |

### 2. Timing e Dinâmica de Voz
- `VAD_ENGINE` (`silero` | `energy` | `browser`), `VAD_SILENCE_MS`, `VAD_THRESHOLD`: detecção de fim de fala.
- `WAKE_WORD_ENABLED`, `WAKE_WORD_PHRASE`: ativação opcional por palavra-chave.
- `BARGE_IN_ENABLED`, `BARGE_IN_SENSITIVITY`: interrupção imediata quando o usuário fala durante a resposta.
- `FILLER_ENABLED`, `FILLER_DELAY_MS`, `FILLER_PHRASES`: frases curtas de preenchimento quando o LLM demora.
- `TTS_RATE`, `TTS_STABILITY`, `RESPONSE_MAX_SENTENCES`, `SYSTEM_PROMPT`.
- `MOCK_LATENCY_MS`, `MOCK_TTS_VOICE`: latência simulada e voz `edge-tts` do modo `mock` (com fallback automático para WAV sintetizado caso esteja offline).

### 3. Animações do Frontend
- `UI_ANIMATION_MODE=particles`, `UI_BACKGROUND_COLOR=#05070d`, `UI_SHOW_DEBUG_HUD=true`.
- `PARTICLES_COUNT`, `PARTICLES_BASE_SPEED`, `PARTICLES_VOICE_REACTIVITY`, `PARTICLES_SIZE_MIN`, `PARTICLES_SIZE_MAX`, `PARTICLES_LINK_DISTANCE`.
- `PARTICLES_COLOR_IDLE`, `PARTICLES_COLOR_LISTENING`, `PARTICLES_COLOR_THINKING`, `PARTICLES_COLOR_SPEAKING`.

---

## Como Executar

### Backend (FastAPI + WebSocket)

1. Crie e ative o ambiente virtual (caso ainda não exista):
   ```powershell
   python -m venv backend\.venv
   backend\.venv\Scripts\python.exe -m pip install -r backend\requirements.txt
   ```
2. Inicie o servidor a partir de `backend/` (porta `8000`):
   ```powershell
   cd backend
   .\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --port 8000
   ```
   Endpoints:
   - `GET http://127.0.0.1:8000/api/health`
   - `GET http://127.0.0.1:8000/api/config`
   - `WS  ws://127.0.0.1:8000/ws/totem`

3. Executar testes automatizados:
   ```powershell
   backend\.venv\Scripts\python.exe -m pytest backend\tests -v
   ```
   Os logs de latência por turno (`ttfa_ms`, `stt_ms`, `llm_ms`, `tts_ms`) são gravados automaticamente em `logs/benchmark.jsonl`.

### Frontend (Vite + TypeScript)

```powershell
cd frontend
npm.cmd install
npm.cmd run dev
```
Acesse a interface no endereço exibido pelo Vite (por padrão `http://localhost:5173`).
