# Relatório Técnico — Totem Interativo em Tempo Real (Dia 1)

**Data:** 01/12/2026  
**Objetivo:** Validar a arquitetura de voz bidirecional em tempo real, integrar o motor de voz (`3totem-realtime`) com o cérebro de IA do Facilitador (`2totem-inovacao-fastapi`) e medir latência (**TTFA** — *Time to First Audio*) e naturalidade em português do Brasil antes dos testes comparativos com outros modelos.

---

## 1. Stack Ativa ao Final do Dia

- **Modo de pipeline:** `VOICE_PIPELINE_MODE=streaming_chunks`
- **STT (Fala → Texto):** `STT_PROVIDER=browser_speech` — **Web Speech API nativa** (`pt-BR`) no navegador/celular *(sem Whisper ativo no momento)*.
- **LLM (Texto / Cérebro):** `LLM_PROVIDER=totem_api` → chama `2totem-inovacao-fastapi` (`http://127.0.0.1:8001/api/chat/stream`), que executa o fluxo **Juiz + Mentor + Arquiteto** na **API da Groq** com o modelo **`openai/gpt-oss-20b`**.
- **TTS (Texto → Voz):** `TTS_PROVIDER=elevenlabs` — **API da ElevenLabs**, modelo **`eleven_flash_v2_5`** (`language_code=pt`), voz **Jessica** (`cgSgspJ2msm6clMCkdW9`), `TTS_RATE=1.0`, `TTS_STABILITY=0.72` e formato `mp3_44100_128`.

---

## 2. Contas, APIs, Modelos e Vozes Testados

| Serviço / Conta | Função | Modelos / Vozes Testados | Status & Observações |
| :--- | :--- | :--- | :--- |
| **Web Speech API (Navegador)** | STT | Reconhecimento nativo `pt-BR` (`browser_speech`) | **Ativo.** Latência de rede ~0 ms no backend; eliminou cortes iniciais e baixa precisão observados no celular com Whisper. |
| **Groq** (`GROQ_API_KEY`) | LLM + STT | **LLM:** `llama-3.1-8b-instant` (`404` na conta), **`openai/gpt-oss-20b`** (~410–580 ms direto; ~1,1–1,6 s no fluxo Juiz+Mentor), `qwen/qwen3.8-27b` (~693 ms)<br>**STT:** `whisper-large-v3-turbo`, `whisper-large-v3` | **Ativo para LLM** (via `2totem-inovacao-fastapi`). Whisper na Groq apresentou baixa qualidade na captura móvel e foi substituído por `browser_speech`. |
| **ElevenLabs** (`ELEVENLABS_API_KEY`) | TTS Generativo | Modelo **`eleven_flash_v2_5`** (`pt`)<br>**Vozes testadas:** `EXAVITQu4vr4xnSDxMaL` (*Sarah*), **`cgSgspJ2msm6clMCkdW9` (*Jessica*)**<br>**Bloqueadas no free:** `PZMcMFpToj1IIYF0QDwX` (`400 free_users_not_allowed`), `n2a9VtkZLl8j1FSXHsL7` (`402 paid_plan_required`) | **Ativo (voz Jessica).** Melhor naturalidade em PT-BR; vozes da *Voice Library* exigem plano pago, enquanto vozes *premade* padrão funcionam no free (limite de 2 requisições simultâneas). |
| **Edge-TTS (Microsoft)** | TTS | `pt-BR-FranciscaNeural` | **Descartado por latência.** Boa dicção e gratuito, porém levou **1,6 s – 2,8 s de TTFA** (até 4,1 s total). |
| **Kokoro-82M (Local / CPU)** | TTS Offline | `kokoro-v1.0.int8.onnx` (erro `ConvInteger` no `onnxruntime`), `kokoro-v1.0.onnx` (310,4 MB; `pf_dora`, `pm_alex`, `pm_santa`) | **Descartado por qualidade em PT-BR.** Custo zero e ~820 ms (warm em CPU), mas soou robótico em português. |
| **OpenAI** (`OPENAI_API_KEY`) | TTS / Realtime | `gpt-4o-mini-tts` (voz `coral`) | **Bloqueado por billing.** Retornou HTTP `429` (`insufficient_quota` / `billing_not_active`). |

---

## 3. Evolução Técnica e Ajustes Realizados Hoje

1. **Base Configurável via `.env` e Proxy Móvel:**
   - Backend FastAPI + WebSocket (`/ws/totem`, `/api/config`, `/api/health`) com métricas automáticas em `logs/benchmark.jsonl` e painel *mobile-first* com partículas reativas em Canvas 2D + painéis de **Diagnóstico** (5 estágios) e **Matriz de Validação**.
   - Túnel remoto para testes no celular: `localhost.run` (limitado em ~19 s) → LocalTunnel (`--use-system-ca`) → **Cloudflare Quick Tunnel** (`cloudflared` via QUIC).
2. **Correção de SSL em Rede Corporativa (Windows):**
   - `build_ssl_context()` usando `ssl.create_default_context()` (certificados raiz do Windows) aplicado em `httpx`, `edge-tts` e `websockets`.
3. **Estabilidade de STT e Turnos (`browser_speech` + VAD):**
   - Corrigido empacotamento WAV/WebM/M4A (`ensure_wav_bytes` / `detect_audio_upload`), bloqueio de envio durante `thinking`, `VAD_SILENCE_MS=700` e filtro opcional de *wake word* (`match_wake_word`).
   - Adicionado `STT_PROVIDER=browser_speech` para reconhecimento contínuo nativo `pt-BR` no celular.
4. **Otimizações de Streaming & Integração com `2totem-inovacao-fastapi`:**
   - Cliente HTTP persistente (`keep-alive`), streaming SSE (`stream_llm_sentences`), fila assíncrona de TTS paralelo por frase e conector `LLM_PROVIDER=totem_api` consumindo `/api/chat/stream` com `tts_enabled: false` e encaminhando eventos `diag`, `matrix` e `reset`.
5. **Estabilização de Velocidade, Volume e Entrega da Matriz:**
   - **Velocidade/Volume:** `TTS_RATE=1.0`, `TTS_STABILITY=0.72`, `previous_text` na ElevenLabs, agrupamento de trechos curtos (`< 45` caracteres, evitando `"Olá!"` sussurrado), normalização RMS por clipe via `GainNode` e `autoGainControl: false` no microfone.
   - **Congelamento na Matriz:** adicionado `Semaphore(2)` + *retry* `429` na ElevenLabs e tratamento dedicado para `estagio == "4_cartao_final"`, abrindo o cartão visual imediatamente com anúncio falado objetivo.

---

## 4. Comparativo de Latência Medida (`logs/benchmark.jsonl`)

| Configuração Testada | `stt_ms` (backend) | `llm_ms` | `tts_ms` (total) | **TTFA (1º áudio)** |
| :--- | :---: | :---: | :---: | :---: |
| Groq Whisper + Groq LLM + Edge-TTS | 390 – 614 ms | 425 – 1.036 ms | 1.792 – 3.468 ms | **1.894 – 3.443 ms** |
| Browser Speech + Groq LLM + Edge-TTS | 0 ms | 504 – 644 ms | 2.891 – 4.166 ms | **1.591 – 2.811 ms** |
| Browser Speech + Groq LLM + Kokoro-82M (CPU) | 0 ms | 451 – 459 ms | 1.520 – 5.978 ms | **814 – 3.591 ms** |
| Browser Speech + Groq SSE direto + ElevenLabs Flash v2.5 | 0 ms | 412 – 499 ms | 841 – 1.034 ms | **778 – 994 ms** |
| **Browser Speech + `totem_api` (Juiz+Mentor Groq) + ElevenLabs Flash v2.5** | **0 ms** | **1.109 – 1.598 ms** *(5.002–5.129 ms na Matriz)* | **357 – 1.872 ms** *(536–927 ms na Matriz)* | **1.469 – 2.338 ms** *(5.200–5.666 ms na Matriz)* |

- **Observação:** no fluxo completo com `2totem-inovacao-fastapi`, o principal tempo restante está no `llm_ms` (`1,1 s – 1,6 s` em turnos normais e `~5 s` na geração da Matriz), pois o `2totem-inovacao-fastapi` executa **2 chamadas sequenciais ao LLM** por turno (Juiz de Maturidade → Mentor/Arquiteto) usando `openai/gpt-oss-20b` (que gera tokens de raciocínio).
- **Testes automatizados do backend (`pytest`):** 13/13 passando.

---

## 5. Próximos Testes (Amanhã)

1. **Testar outros LLMs no `2totem-inovacao-fastapi`** (foco em reduzir `llm_ms` de ~1,3 s para < 600 ms):
   - Comparar `qwen/qwen3.8-27b` na Groq, modelos via LiteLLM interno (`gemma4-26b-cpu` / `lfm3-omni-2b-cpu` / modelos rápidos sem *reasoning*) ou `gpt-4o-mini` / `gemini-2.5-flash` para o Juiz (JSON estrito).
2. **Testar arquiteturas S2S Nativas (Áudio-para-Áudio):**
   - `VOICE_PIPELINE_MODE=realtime_gemini` (Gemini Multimodal Live) ou `realtime_openai` (caso créditos OpenAI sejam ativados) para comparar latência e expressividade contra a cascata otimizada.
3. **Comparar STT alternativo em ambiente com ruído:**
   - Validar `browser_speech` vs `faster_whisper` local / Deepgram Streaming para ambientes de totem físico com barulho.

---

# Atualização — Dia 2 (02/12/2026): Turn-taking, Experimento Tev1 e Vozes TTS Gratuitas

## 1. Stack Ativa ao Final do Dia 2

- **Modo de pipeline:** `VOICE_PIPELINE_MODE=streaming_chunks`
- **STT:** `STT_PROVIDER=browser_speech` com debounce inteligente (`TURN_DEBOUNCE_MS=900`, `TURN_HESITATION_MS=2400`) e detecção de voz não-transcrita (`hadUntranscribedVoice`).
- **LLM:** `LLM_PROVIDER=totem_api` (`2totem-inovacao-fastapi`, Groq `qwen/qwen3.8-27b`).
- **TTS:** `TTS_PROVIDER=browser_tts` (`0 ms` de síntese no servidor; custo zero, voz nativa do celular/navegador).

## 2. Testes Realizados no Dia 2

| Teste / Provedor | Configuração | `llm_ms` | `tts_ms` | **TTFA** | Resultado / Observações |
| :--- | :--- | :---: | :---: | :---: | :--- |
| **ElevenLabs Flash v2.5** | `streaming_chunks` + `totem_api` (`qwen/qwen3.8-27b`) | `1.861 – 3.326 ms` | `588 – 1.128 ms` | **`2.556 – 3.915 ms`** | Boa voz e resposta consistente, mas depende de API externa paga. |
| **Kokoro-82M (Local CPU)** | `TTS_PROVIDER=kokoro`, voz `pf_dora` (`pt-br`) | `1.337 – 1.814 ms` | `2.074 ms` *(cold: `5.025 ms`)* | **`3.411 – 6.839 ms`** | **Descartado.** Lento na CPU e prosódia não natural em PT-BR. |
| **Edge-TTS (Microsoft)** | `TTS_PROVIDER=edge_tts`, `pt-BR-ThalitaMultilingualNeural` | `1.184 – 3.100 ms` | `3.192 – 7.541 ms` | **`4.911 – 8.725 ms`** | **Descartado.** Latência alta na rede e voz multilíngue pronunciou `"Prazer"` como `"pricier"`. |
| **Browser TTS (Nativo)** | `TTS_PROVIDER=browser_tts` | `~1,2 – 1,9 s` | **`0 ms`** | **~1,2 – 1,9 s** | **Ativo.** Grátis, sem API externa e sem gargalo de rede no TTS. |

## 3. Turn-taking, Hesitações e Experimento com `Tev1`

- **Debounce inteligente + hesitação sonora:** como o `browser_speech` do Chrome/Android remove disfluências (`"é"`, `"ééé"`, `"ãh"`), foi implementado `TURN_DEBOUNCE_MS=900` / `TURN_HESITATION_MS=2400` com detecção de palavras pendentes (`HESITATION_OR_DANGLING_WORDS`) e atividade de voz sem novo texto (`hadUntranscribedVoice`).
- **Experimento `Tev1` (`tev1:0.8b`) — testado e removido:**
  - No LiteLLM interno (`10.1.3.141:4000`), `tev1-0.8b-cpu` e `tev1-4b-cpu` falharam com HTTP `400` (`"does not support chat"`) por estarem cadastrados como `ollama_chat/...` em vez de `ollama/...`.
  - Rodando localmente no Ollama (`127.0.0.1:11434/v1/systemone`, modo `noul`), teve cold start de `18,3 s` e warm de `~760–1.220 ms` (vs `~2,8 s` usando `localhost` por fallback IPv6 no Windows). Na prática deixou o fluxo de pausa menos previsível e foi **completamente removido** do código.
- **Correção no `Edge-TTS`:** aumentado `timeout_s` de `3.0 s` para `8.0 s` em `synthesize_edge_tts` para evitar fallback silencioso para o zumbido modulado (`synthesize_modulated_wav`).
- **Testes automatizados (`pytest`):** 13/13 passando; build Vite/TypeScript sem erros.
