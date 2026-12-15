# Diário de Testes & Evolução — Totem Interativo em Tempo Real

> Documentação consolidada da arquitetura atual, stack de IAs, prompts dos agentes, evolução de UX/voz, fallbacks e checklist de testes do **Totem Interativo de Inovação**.

---

## 1. Arquitetura & Stack Atual de IAs (`Info IA`)

O sistema opera em dois serviços integrados + túnel público:

| Camada | Provedor / Tecnologia | Hospedagem | Detalhes Técnicos |
| :--- | :--- | :--- | :--- |
| **Frontend (UI & Voz)** | Vite + TypeScript + Tailwind + Canvas 2D | Local (`5173`) / Cloudflare Tunnel | Partículas reativas em 60 FPS, Web Audio API, AEC nativo, Wake Word e HUD ocultável |
| **Backend Realtime** | FastAPI + WebSocket (`/ws/totem`) | Local (`8000`) | Pipeline `streaming_chunks` (STT -> LLM streaming por frase -> TTS paralelo) |
| **STT (Voz -> Texto)** | `browser_speech` (Web Speech API) | Local (Navegador / 0 ms) | Opção configurável em `.env` para `groq_whisper` (`whisper-large-v3`) |
| **LLM (Orquestração)** | `totem_api` -> `2totem-inovacao-fastapi` | Local (`8001`) + API Externa (Groq) | `qwen/qwen3.8-27b` (`reasoning_effort: "none"`) para Mentor, Arquiteto e Juiz |
| **TTS (Texto -> Voz)** | `elevenlabs` | API Externa (ElevenLabs) | `eleven_flash_v2_5` · voz `cgSgspJ2msm6clMCkdW9` (`mp3_44100_128`) com chave reserva |

### Parâmetros de Turn-Taking (`.env`)
- `VOICE_PIPELINE_MODE=streaming_chunks`
- `STT_PROVIDER=browser_speech`
- `LLM_PROVIDER=totem_api` (`http://127.0.0.1:8001`)
- `TTS_PROVIDER=elevenlabs`
- `WAKE_WORD_ENABLED` / `E aí Totem` (início de sessão por voz)
- **Fallbacks configurados:**
  - **ElevenLabs:** `ELEVENLABS_API_KEY` + `ELEVENLABS_API_KEY_FALLBACK` (`3totem-realtime/backend/app/pipelines/providers.py`).
  - **Groq:** `GROQ_API_KEY` + `GROQ_API_KEY_FALLBACK` (`2totem-inovacao-fastapi/main.py`) + fallback automático entre modelos preservando 100% do histórico local da sessão.

---

## 2. Prompts Atuais dos Agentes (`2totem-inovacao-fastapi/main.py`)

### 2.1. Juiz (`SYSTEM_PROMPT_JUIZ`)
Responsável por auditar cada turno, extrair os campos sem inventar informações e definir o estágio (`0_chegada` a `5_encerramento`).

```text
Você é um Auditor Sênior de Inovação Corporativa. Analise o resumo persistido, o histórico recente e a mensagem atual do usuário.

Retorne EXCLUSIVAMENTE um JSON válido (sem markdown ou texto extra):
{
  "estagio": "0_chegada" | "1_entender" | "2_lapidar" | "3_mvp" | "4_cartao_final" | "5_encerramento",
  "nome_usuario": "string",
  "setor_usuario": "string",
  "identidade_confirmada": true | false,
  "ideia_dor": "string",
  "quem_sofre": "string",
  "ideia_lapidada": "string",
  "ideia_confirmada": true | false,
  "solucao_mvp": "string",
  "mvp_definido": true | false,
  "pontos_cegos_auditados": "string",
  "o_que_falta_descobrir": "string"
}

MAPEAMENTO DOS 5 PONTOS DA IDEIA:
- `ideia_dor` = A ideia (contexto, situação ou demanda inicial trazida pelo colaborador).
- `ideia_lapidada` = O problema (qual é o problema central identificado na situação).
- `quem_sofre` = O principal impacto (qual o principal benefício/impacto esperado com a melhoria).
- `pontos_cegos_auditados` = Como é atualmente (como esse processo funciona hoje na prática).
- `solucao_mvp` = O que poderia ser feito diferente para melhorar esse processo? (proposta concreta de melhoria/solução).

REGRAS ESTRITAS:
- PROIBIDO INVENTAR CAMPOS: Preencha SOMENTE o que o colaborador realmente disse ou confirmou.
- `identidade_confirmada`: true somente quando nome_usuario e setor_usuario estiverem preenchidos E confirmados.
- `ideia_confirmada`: true somente quando o assistente já explorou/confirmou A ideia e O problema com o colaborador.
- `mvp_definido`: true somente quando o colaborador já explicou a melhoria e confirmou o resumo final.
```

### 2.2. Mentor (`SYSTEM_PROMPT_MENTOR` + `COMPORTAMENTO_ESTAGIO`)
Conduz o diálogo socrático em voz alta (frases curtas, no máximo 1 pergunta por turno).

```text
Você é um Facilitador Socrático de Inovação em um Totem Corporativo da Unimed.

MISSÃO: Conduzir um diálogo leve e objetivo para ajudar o colaborador a mapear estes 5 pontos da ideia:
1. A ideia
2. O problema
3. O principal impacto
4. Como é atualmente
5. O que poderia ser feito diferente para melhorar esse processo?

REGRAS:
1. TAMANHO: Máximo 2 a 3 frases curtas (até 45 palavras).
2. APENAS 1 PERGUNTA: Use só UM '?' e UMA pergunta simples por turno.
3. NÃO PERGUNTE O ÓBVIO: Valide o que deduziu em 1 frase curta e já pergunte o próximo ponto.
4. AJUDE A CONSTRUIR SE TRAVAR: Proponha 1 ou 2 sugestões práticas ligadas ao contexto.
5. FIDELIDADE: Fale apenas do que o usuário trouxe.
6. CANAIS DA UNIMED: Teams e Spark para equipes internas; Aplicativo da Unimed e ISA (WhatsApp oficial) para beneficiários; sistemas reais como MV, MV PEP, Protheus, Chatwoot, Painel Simplifica.
7. TOM HUMANO E PALAVRAS COMUNS: Sem jargões corporativos.
```

**Roteiro por estágio (`COMPORTAMENTO_ESTAGIO`):**
- `0_chegada`: Pede Nome e Setor -> confirma identidade -> pergunta a ideia.
- `1_entender`: Valida a ideia com pergunta prática -> mapeia O problema -> mapeia O principal impacto.
- `2_lapidar`: Pergunta como o processo funciona atualmente no dia a dia.
- `3_mvp`: Pergunta o que poderia ser feito diferente -> resume e pede confirmação antes do cartão final.

### 2.3. Arquiteto (`SYSTEM_PROMPT_ARQUITETO`)
Gera o cartão enxuto da **Matriz de Validação da Ideia** no estágio `4_cartao_final` e se despede citando o registro no **Memora**.

```text
Você é o Arquiteto de Projetos de Inovação Corporativa.
O colaborador mapeou os 5 pontos da ideia. Entregue o cartão final bem enxuto e objetivo.

REGRAS:
- CONCISÃO MÁXIMA: Cada um dos 5 itens deve ter NO MÁXIMO 1 frase curta e direta (10 a 18 palavras por item).
- TOM HUMANO: Escreva simples e fiel ao que o colaborador disse, sem jargões.
- IDENTIDADE: Parabenize ESTRITAMENTE pelo "Nome do Colaborador" do [Diagnóstico Consolidado].
- FORMATAÇÃO: 5 itens numerados (sem tabela markdown).
- ENCERRAMENTO: Informe que a ideia foi registrada no Memora, parabenize como Inovador(a) e finalize dando tchau (sem pergunta final).
```

### 2.4. Fechamento (`SYSTEM_PROMPT_FECHAMENTO`)
```text
Você é um Consultor de Inovação em um Totem Corporativo.
Fale de forma humana, leve e com palavras comuns do dia a dia (máximo 2 frases curtas):
1. Comece sempre se despedindo com simpatia ("Tchau, <Nome>! Até logo!").
2. Se a Matriz já foi entregue, reforce que o time vai avaliar a ideia no Memora; caso contrário, deseje um ótimo trabalho.
3. NÃO faça nenhuma pergunta.
```

---

## 3. Evolução & Ajustes Realizados nos Testes

1. **Painel `Info IA`:** Exibição em tempo real de STT, LLM, TTS, pipeline e parâmetros de turn-taking via `/api/ai-info`.
2. **Matriz de Validação Enxuta:** Remoção de tabela gigante/textões; exibição em 5 cards objetivos (`A ideia`, `O problema`, `O principal impacto`, `Como é atualmente`, `O que poderia ser feito diferente`).
3. **Sessão por Voz (`E aí Totem` -> `Tchau`):**
   - Tela de espera centralizada (`Diga: E aí Totem`).
   - Detecção de wake word para iniciar sessão e detecção local de despedida (`tchau`, `bye bye`, `até logo`, etc.) **sem chamar a LLM**, encerrando imediatamente e voltando ao modo de espera.
   - Proteção contra falsos positivos de despedida no meio de frases comuns (ex.: *"até mais..."*).
4. **Animação da Mão Dando Tchau + Split-Screen Final:**
   - Partículas douradas (`#fbbf24`) formando mão orgânica acenando.
   - Na entrega da Matriz (`4_cartao_final`), o cartão abre à direita e as partículas deslizam para a esquerda (`width * 0.27`).
   - As partículas normais continuam reagindo enquanto a IA fala a última frase; só ao terminar a fala final a mão dourada aparece acenando na esquerda.
5. **Modo Limpo / Esconder Hub (`#hide-hud-btn` / tecla `F`):**
   - Oculta botões inferiores, pill de status/TTFA, Debug HUD e toasts.
   - Mantém visíveis o canvas de partículas, o prompt `"E aí Totem"`, o **Mapeamento ao vivo** durante a conversa e a **Matriz** final, com um ícone discreto no canto inferior direito para restaurar o HUD.
6. **Resiliência de APIs & Automação:**
   - Fallback automático de chave no **ElevenLabs** (`ELEVENLABS_API_KEY_FALLBACK`).
   - Fallback automático de chave na **Groq** (`GROQ_API_KEY_FALLBACK`) preservando 100% do histórico local no FastAPI e separação de modelos (`qwen/qwen3.8-27b` para Mentor/Arquiteto + `openai/gpt-oss-20b` com `reasoning_effort="low"` para Juiz).
   - Scripts `iniciar-totem.bat` e `parar-totem.bat` para subir/encerrar os 4 serviços (`8001`, `8000`, `5173` e Cloudflare Tunnel) em um clique.
7. **Animação da Logo em Orbs Coloridos (`ParticlesRenderer`):**
   - `320` orbs padrão nas 8 cores da logo em todos os estados (`idle`, `listening`, `thinking`, `speaking`).
   - `Ouvindo` girando em órbita; `Pensando` alinhando os orbs na logo com onda cinza varrendo da esquerda para a direita; `Falando` com os 8 segmentos coloridos pulsando com a voz; e dispersão rápida de `0,3 s` ao retornar para `Dormindo`.
   - Sliders do Debug HUD (`count`, `base_speed`, `link_distance`, `voice_reactivity`) integrados em todos os estados.

---

## 4. Vozes Configuradas & Testadas (TTS)

Escala de avaliação qualitativa usada nos testes: **Ótima** · **Boa** · **Mediana** · **Ruim** · **Horrível**.

| Provedor | Voz / Modelo | Avaliação (Sonoridade & Uso) | Status / Observação |
| :--- | :--- | :---: | :--- |
| **ElevenLabs** | **Jessica - Playful, Bright, Warm** (`cgSgspJ2msm6clMCkdW9`) | **Ótima** | **Ativa atualmente** (`.env`, `eleven_flash_v2_5`) — mais natural, expressiva e rápida em PT-BR |
| **ElevenLabs** | **Sarah - Mature, Reassuring, Confident** (`EXAVITQu4vr4xnSDxMaL`) | **Boa** | Padrão anterior (`config.py` / `.env.example`) — clara, porém mais formal/madura |
| **Edge TTS** | `pt-BR-ThalitaMultilingualNeural` | **Boa / Mediana** | Configurada em `.env` (`MOCK_TTS_VOICE`) — boa dicção, leve tom sintético |
| **Edge TTS** | `pt-BR-FranciscaNeural` | **Mediana** | Padrão (`config.py` / `.env.example`) — funcional, mas menos fluida em diálogo rápido |
| **Piper (Local)** | `pt_BR-dii-high` / `pt_BR-faber-medium` | **Mediana / Ruim** | Modelos ONNX em `backend/models/piper/` — roda offline, mas soa robótica |
| **Kokoro-82M (Local)** | `af_heart` / `pf_dora` (`pm_alex`, `pm_santa`) | **Ruim / Horrível** | Sotaque estrangeiro / pronúncia artificial em PT-BR |
| **OpenAI TTS** | `alloy` | **Boa** | Suportada em `providers.py` (não é o padrão atual) |
| **Navegador** | `SpeechSynthesis` nativa do dispositivo | **Ruim** | Fallback / modo `browser_tts` — varia por SO e soa robótica |

### Por que escolhemos o ElevenLabs (`eleven_flash_v2_5`)
- **Melhor sonoridade e naturalidade:** entonação humana, ritmo fluido e pronúncia natural em Português (muito superior às vozes locais ONNX como Piper/Kokoro e às vozes padrão do navegador).
- **Baixa latência em tempo real:** com o modelo `eleven_flash_v2_5` em streaming por frase, o TTS gera áudio em **~500 ms a 1.000 ms** na maioria dos turnos (média de `824 ms` em `logs/benchmark.jsonl`).
- **Continuidade entre frases (`previous_text`):** mantém a mesma prosódia e cadência quando uma resposta é quebrada em múltiplas frases paralelas.
- **Ajuste fino & resiliência:** controle direto de `stability`, `similarity_boost` e `speed`, além de fallback automático para chave reserva (`ELEVENLABS_API_KEY_FALLBACK`).

---

## 5. Modelos de LLM Configurados & Testados

| Provedor / Arquitetura | Modelo | Papel / Uso | Qualidade de Escrita | Velocidade / Latência |
| :--- | :--- | :--- | :---: | :--- |
| **Groq (`totem_api`)** | `qwen/qwen3.8-27b` (`reasoning_effort: "none"`) | **Ativo** (Mentor & Arquiteto) | **Ótima** | **Rápido** (`~1,0–1,9 s` em streaming SSE; `8.000 TPM`/chave) |
| **Groq (`totem_api`)** | `openai/gpt-oss-20b` (`reasoning_effort: "low"`) | **Ativo** (Juiz estruturado) | **Boa** | **Rápido** (`~0,5–1,5 s`; estourava `8.000 TPM` quando usado nos 2 papéis juntos) |
| **Groq (`totem_api`)** | `openai/gpt-oss-120b` | Fallback automático na cadeia | **Boa** | **Médio** (`8.000 TPM`, acionado se o modelo primário falhar) |
| **LiteLLM Corporativo** | `gemma4-26b-cpu` | Opção rede interna (`.env`) | **Excelente** | **Lento** (roda em CPU no servidor interno `10.1.3.141:4000`) |
| **n8n Webhook (Unimed)** | `gemini-2.5-flash` (2 agentes sequenciais) | Testado em `04/12` (`5` turnos) | **Ótima** | **Demora muito** (`11,6 s` média, picos de `22,1 s` sem streaming — inviável p/ voz) |
| **Ollama (Local)** | `llama3.2:3b` / `lfm3` | Opção local offline (`.env`) | **Mediana / Ruim** | **Demora muito** (limitado por CPU local e menos fiel ao JSON do Juiz) |

### Por que escolhemos `totem_api` + Groq (`qwen/qwen3.8-27b` + `openai/gpt-oss-20b`)
- **Streaming token-a-token (SSE):** permite enviar a 1ª frase ao ElevenLabs enquanto o restante da resposta ainda está sendo gerado (TTFA médio de **`2,39 s`**).
- **Baldes de TPM separados:** usar `qwen/qwen3.8-27b` no Mentor/Arquiteto e `openai/gpt-oss-20b` no Juiz dobra a cota para **`16.000 TPM` por chave**, reduzindo bloqueios `429`.
- **Resiliência com histórico preservado:** fallback automático entre `GROQ_API_KEY` e `GROQ_API_KEY_FALLBACK` mantendo 100% do histórico da conversa no FastAPI local.

---

## 6. Tempos de Resposta Medidos (`logs/benchmark.jsonl`)

Métricas reais registradas nas sessões de `04/12/2026` a `07/12/2026` no modo `streaming_chunks`:

### 6.1. Por Componente (Operação Normal `totem_api`, `n = 112` turnos)
| Etapa / Componente | Média | Mínimo | Máximo | Observação |
| :--- | ---: | ---: | ---: | :--- |
| **STT (`browser_speech`)** | **0 ms** | 0 ms | 0 ms | Transcrição nativa no navegador |
| **LLM (`totem_api` + Groq)** | **1.781 ms** (~1,8 s) | 893 ms | 4.249 ms | Streaming SSE (`qwen/qwen3.8-27b` + Juiz) |
| **TTS (`elevenlabs` `eleven_flash_v2_5`)** | **824 ms** (~0,8 s) | 409 ms | 2.907 ms | Pico isolado de `6.516 ms` em retry/fallback |
| **TTFA Total (até o 1º áudio)** | **2.389 ms** (~2,4 s) | **1.396 ms** | 5.195 ms | Usuário ouve a 1ª frase enquanto o resto gera |

### 6.2. Comparativo por Cenário
| Cenário | Turnos | `llm_ms` (Média) | `llm_ms` (Mín / Máx) | `tts_ms` (Média) | `ttfa_ms` (Média) |
| :--- | :---: | ---: | :---: | ---: | ---: |
| **`totem_api` normal (sem 429)** | 112 | **1.781 ms** | 893 / 4.249 ms | 824 ms | **2.389 ms** |
| **Sessões `07/12` (inclui picos de 429)** | 68 | **3.681 ms** | 893 / 21.331 ms | 880 ms | **4.367 ms** |
| **Webhook `n8n` (`gemini-2.5-flash`)** | 5 | **11.604 ms** | 2.906 / 22.089 ms | 1.416 ms | **12.269 ms** |

> **Observação:** Em `07/12`, os picos de `13–21 s` ocorriam quando `GROQ_MODEL` e `GROQ_JUIZ_MODEL` compartilhavam o mesmo modelo (`8.000 TPM` na Groq); após separar para `qwen/qwen3.8-27b` (Mentor/Arquiteto) e `openai/gpt-oss-20b` (`reasoning_effort="low"`, Juiz), a cota por minuto dobrou para `16.000 TPM` por chave.

### 6.3. Percentis P50 / P95 / P99 & Consumo de APIs

**Latência (`logs/benchmark.jsonl`):**
| Recorte | Métrica | **P50** | **P95** | **P99** |
| :--- | :--- | ---: | ---: | ---: |
| **`totem_api` normal (sem 429, `n = 112`)** | `llm_ms` | 1.590 ms | 3.489 ms | 4.200 ms |
| **`totem_api` normal (sem 429, `n = 112`)** | `tts_ms` | 644 ms | 1.557 ms | 2.613 ms |
| **`totem_api` normal (sem 429, `n = 112`)** | `ttfa_ms` | 2.207 ms | 4.051 ms | 5.043 ms |
| **Base completa (`n = 388` turnos)** | `ttfa_ms` | 2.250 ms | 8.121 ms | 16.009 ms |

**ElevenLabs (painel geral 20/11 a 07/12 + `/v1/history` das 2 chaves atuais):**
- **Painel geral (`20/11` a `07/12`):** `10,1K` créditos · `19,3K` caracteres · `19 min` de áudio · média de `35,1` créditos/requisição · `287` requisições faturáveis.
- **2 chaves atuais (`/v1/history`, `n = 113` áudios):** `2.697` caracteres (`1.423 / 10.000` principal + `1.274 / 10.000` reserva).
- **Por frase enviada ao TTS (`n = 113`):** **P50 = 24 chars** · **P95 = 41 chars** · **P99 = 55 chars**.

**Groq (custo projetado no painel Groq — 22/11 a 07/12):**
- **Total projetado (`Total Spend`):** **\$1.38 USD**
  - `qwen/qwen3.8-27b`: **\$1.07**
  - `openai/gpt-oss-120b`: **\$0.15**
  - `openai/gpt-oss-20b`: **\$0.15**
  - `whisper-large-v3-turbo`: **\$0.01** (testes STT de 01/12)
  - `whisper-large-v3`: **\$0.00** (`<$0.01`, testes STT de 01/12)

---

## 7. Checklist de Testes de Validação

- [ ] **Inicialização:** Executar `iniciar-totem.bat` e confirmar as 4 janelas ativas (API `8001`, Backend `8000`, Frontend `5173`, Cloudflare Tunnel).
- [ ] **Tela de Espera:** Confirmar exibição de `"Diga: E aí Totem"` no centro e ativar microfone.
- [ ] **Wake Word:** Dizer `"E aí Totem"` e verificar transição para `Ouvindo` e saudação inicial.
- [ ] **Fluxo Completo (5 Pontos):**
  - Informar nome e setor -> confirmar identidade.
  - Apresentar ideia curta -> verificar se a IA aprofunda/confirma sem inventar problema/impacto.
  - Responder problema, impacto, processo atual e melhoria -> confirmar resumo final.
- [ ] **Finale Split-Screen:**
  - Verificar abertura da Matriz à direita e deslocamento das partículas para a esquerda.
  - Verificar que a mão dourada (`#fbbf24`) só aparece na esquerda **após** a IA terminar de falar a última frase.
- [ ] **Despedida Local:** Dizer `"tchau"` / `"até logo"` / `"bye bye"` e confirmar retorno imediato para `"E aí Totem"` sem chamada extra de LLM.
- [ ] **Modo Limpo:** Clicar no ícone de olho cortado (ou apertar `F`) e confirmar que botões/badges somem mantendo o Mapeamento ao vivo e a Matriz visíveis.
