# Relatório de Latência: Webhook n8n vs. `totem_api` (Groq)

> **Status atual:** `.env` revertido para `LLM_PROVIDER=totem_api`.  
> **Fonte dos dados:** registros reais de sessão em [`logs/benchmark.jsonl`](logs/benchmark.jsonl) (04/12/2026).

---

## 1. Resumo Executivo

| Métrica | `totem_api` (FastAPI + Groq `qwen/qwen3.8-27b`) | Webhook `n8n` (Unimed · `gemini-2.5-flash`) | Diferença |
| :--- | :---: | :---: | :---: |
| **Turnos analisados** | 20 turnos (13:14 – 13:20) | 5 turnos (13:49 – 13:50) | — |
| **LLM / Webhook — Média** | **1.898,1 ms** (~1,9 s) | **11.604,5 ms** (~11,6 s) | **6,1x mais lento no n8n** |
| **LLM / Webhook — Mínimo** | 1.035,0 ms (~1,0 s) | 2.906,1 ms (~2,9 s) | 2,8x mais lento |
| **LLM / Webhook — Máximo** | 3.275,3 ms (~3,3 s) | **22.089,5 ms** (~22,1 s) | **6,7x mais lento** |
| **TTFA (até 1º áudio) — Média** | **2.544,2 ms** (~2,5 s) | **12.268,9 ms** (~12,3 s) | **4,8x mais lento no n8n** |
| **TTFA — Mínimo / Máximo** | 1.444,3 ms / 3.894,7 ms | 3.510,8 ms / **22.700,7 ms** | Pico de 22,7 s |
| **TTS (ElevenLabs) — Média** | 1.047,9 ms | 1.415,6 ms | — |

---

## 2. Tempos Medidos Turno a Turno no Webhook `n8n`

Sessão executada em `04/12/2026` entre `13:49:26` e `13:50:55` (horário de Brasília, `16:49`–`16:50 UTC`):

| Turno | Timestamp (UTC) | `llm_ms` (Webhook n8n) | `tts_ms` (ElevenLabs) | `ttfa_ms` (Total até 1º áudio) |
| :---: | :--- | ---: | ---: | ---: |
| 1 | `2026-12-04T16:49:26.535432+00:00` | **18.018,4 ms** (18,0 s) | 1.697,86 ms | **18.849,5 ms** (18,8 s) |
| 2 | `2026-12-04T16:49:46.124326+00:00` | 2.906,1 ms (2,9 s) | 1.285,30 ms | 3.510,78 ms (3,5 s) |
| 3 | `2026-12-04T16:50:08.041413+00:00` | **10.802,56 ms** (10,8 s) | 1.444,64 ms | **11.450,77 ms** (11,5 s) |
| 4 | `2026-12-04T16:50:38.084917+00:00` | **22.089,48 ms** (22,1 s) | 1.281,03 ms | **22.700,65 ms** (22,7 s) |
| 5 | `2026-12-04T16:50:55.595683+00:00` | 4.205,93 ms (4,2 s) | 1.369,04 ms | 4.832,76 ms (4,8 s) |

> **Observação:** Em uma checagem posterior às `13:52:05` direto no endpoint `https://n8n.unimedsulcapixaba.coop.br/webhook/61d99c35-c03f-4438-bfd4-359e89d05db8`, o webhook retornou HTTP `404` (`11–58 ms`), indicando que o workflow havia sido desativado/pausado após o teste.

---

## 3. Por que o `n8n` ficou lento para Voz em Tempo Real

1. **Ausência de streaming token-a-token:** O webhook do n8n só responde quando o workflow inteiro termina. O backend de voz precisa esperar 100% da resposta antes de mandar a primeira frase para o ElevenLabs.
2. **Duas chamadas sequenciais no `gemini-2.5-flash`:** Em cada turno o n8n executa `Juiz de Maturidade` -> `Máquina de Estados` -> `Agente (Mentor/Arquiteto/Fechamento)` + leitura/gravação de `Window Buffer Memory`, somando latência de fila/inferência do Gemini (chegando a **18 s** e **22 s**).
3. **Comparação com `totem_api`:** No `2totem-inovacao-fastapi` + Groq (`qwen/qwen3.8-27b` com `reasoning_effort="none"`), a resposta entra em streaming SSE token a token, permitindo sintetizar a primeira frase no ElevenLabs em **1,4 s a 3,9 s** (média de **2,5 s** de TTFA).
