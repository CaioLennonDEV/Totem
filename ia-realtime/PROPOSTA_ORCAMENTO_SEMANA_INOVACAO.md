# Proposta Técnica & Orçamento — Totem Interativo de Inovação (Semana da Inovação)

> **Objetivo:** Especificar o ambiente recomendado de produção e a estimativa de custo real para operar o **Totem Interativo de Voz com IA** durante os **5 dias da Semana da Inovação**, com base nas métricas reais coletadas nos testes de bancada.

---

## 1. Arquitetura Recomendada para Produção

Para entregar latência conversacional (**~2,4 s até o 1º áudio**) e estabilidade durante o evento, a arquitetura recomendada é:

| Camada | Solução Recomendada | Motivo Técnico |
| :--- | :--- | :--- |
| **Interface & Voz (Cliente)** | Frontend Web (`vite build` em produção) no **Google Chrome / Edge** | Renderização 60 FPS (logo em 320 orbs + Matriz split-screen), Web Audio API e `Wake Word` (`E aí Totem`) |
| **STT (Voz -> Texto)** | **`browser_speech`** (Web Speech API) · Backup: `groq_whisper` (`whisper-large-v3-turbo`) | Latência **0 ms** e custo **\$0** no navegador; `groq_whisper` disponível como reserva |
| **LLM (Orquestração)** | **`totem_api` (`2totem-inovacao-fastapi`) + Groq (Tier Pago / On-Demand)** | Streaming SSE: `qwen/qwen3.8-27b` (Mentor/Arquiteto) + `openai/gpt-oss-20b` (Juiz) — média de **1,78 s** |
| **TTS (Texto -> Voz)** | **ElevenLabs (`eleven_flash_v2_5`, voz Jessica)** · Backup: `edge_tts` | Melhor naturalidade em PT-BR e baixa latência (**~824 ms** média/frase; **0,5 crédito/char**) |
| **Backend & Orquestrador** | `3totem-realtime` (`uvicorn :8000`) + `2totem-inovacao-fastapi` (`uvicorn :8001`) | Gerencia WebSocket, estado dos 5 pontos da Matriz, fallbacks e histórico local |
| **Exposição HTTPS** | **Domínio/Proxy Reverso interno (Nginx/Caddy) ou Cloudflare Tunnel fixo** | HTTPS é obrigatório para acesso ao microfone; **não usar** Quick Tunnel temporário no evento |

---

## 2. Ambiente & Hardware Recomendado (Por Totem)

### 2.1. Estação do Totem (Físico / Kiosk)
- **Computador / Mini-PC:** Processador Intel i5 / Ryzen 5 (ou superior), 8–16 GB RAM, Windows 10/11 ou Linux, rodando navegador em **Modo Kiosk (tela cheia)** + Modo Limpo (`tecla F`).
- **Áudio (Crítico para evento presencial):**
  - **Microfone direcional USB** (cardioide/lapela/headset ou array com cancelamento de ruído) posicionado próximo ao usuário — evita captura de conversas paralelas no salão.
  - **Caixa de som direcional ou fone** (preferencialmente com AEC do navegador ativo).
- **Rede:** Cabo Ethernet (preferencial) ou Wi-Fi dedicado estável com saída HTTPS para `api.groq.com` e `api.elevenlabs.io`.

### 2.2. Servidor da Aplicação
- **Hospedagem:** Pode rodar na própria máquina do Totem ou em **1 VM interna (2 vCPU, 4 GB RAM)** atendendo todos os totens simultaneamente.
- **Custo de Infraestrutura:** **\$0** usando VM/PC interno da empresa (ou **~\$12 a \$24 USD/mês** caso opte por VPS externa).

---

## 3. Base de Cálculo (Métricas Reais dos Testes)

Com base nos registros reais de `logs/benchmark.jsonl` e nos painéis da Groq e ElevenLabs:

- **1 atendimento completo** = média de **10 turnos** (~30 frases curtas sintetizadas no TTS).
- **ElevenLabs (`eleven_flash_v2_5`):**
  - Consumo medido no painel: `10,1K` créditos para `287` requisições (**35,1 créditos/requisição** em média, pois o modelo Flash v2.5 consome **0,5 crédito por caractere**).
  - **Por atendimento (~30 frases):** `30 x 35,1` = **~1.050 créditos** (~2.100 caracteres / ~1,5–2 min de áudio).
- **Groq (LLM):**
  - Custo medido nos testes (~25–30 sessões, 388 turnos): **\$1.38 USD total** (**~\$0.04 a \$0.06 USD por atendimento**).
  - Preços de referência On-Demand: `qwen/qwen3.8-27b` (\$0,80/1M entrada · \$4,00/1M saída) e `openai/gpt-oss-20b` (\$0,075–0,17/1M entrada · \$0,30–0,36/1M saída).

> **Por que NÃO usar plano gratuito no evento:**
> - **ElevenLabs Free** (`10.000` créditos) não permite uso comercial e esgota em **~9 atendimentos**.
> - **Groq Free** possui teto de `8.000 TPM` por modelo, o que gerou picos de **13 s a 22 s** (`429 Rate Limit`) em sessões seguidas. No tier pago (**On-Demand / Developer**), esse gargalo desaparece.

---

## 4. Estimativa de Custo — Semana da Inovação (5 Dias)

### Cenário A — Piloto / Movimento Moderado (1 Totem · ~30 atendimentos/dia = **150 atendimentos**)
| Item | Consumo Estimado | Plano / Recarga Recomendada | Custo Estimado (USD) |
| :--- | :--- | :--- | :---: |
| **ElevenLabs (TTS)** | ~157.500 créditos | **Plano Pro** (600.000 créditos/mês, 44.1kHz, licença comercial) | **\$99,00 / mês** |
| **Groq (LLM On-Demand)** | ~\$7,50 em tokens | **Crédito On-Demand** (com margem de segurança) | **\$15,00 – \$20,00** |
| **STT (`browser_speech`)** | — | Nativo no navegador | **\$0,00** |
| **Infraestrutura** | 1 PC/VM interna | Servidor local/interno | **\$0,00** |
| **TOTAL (Variável + Assinatura 1 mês)** | | | **\$114,00 – \$119,00 USD** |

*(Alternativa mais enxuta para Cenário A: ElevenLabs **Creator \$22/mês** com 121.000 créditos + compra avulsa de créditos extras para os ~37K faltantes; porém o **Pro \$99** evita qualquer risco de bloqueio no meio do evento.)*

---

### Cenário B — Recomendado / Evento Movimentado (1–2 Totens · ~60 atendimentos/dia = **300 atendimentos**)
| Item | Consumo Estimado | Plano / Recarga Recomendada | Custo Estimado (USD) |
| :--- | :--- | :--- | :---: |
| **ElevenLabs (TTS)** | ~315.000 créditos | **Plano Pro** (600.000 créditos/mês — quase **2x de folga**) | **\$99,00 / mês** |
| **Groq (LLM On-Demand)** | ~\$15,00 em tokens | **Crédito On-Demand** (com margem de segurança) | **\$25,00 – \$30,00** |
| **STT (`browser_speech` + reserva Whisper)** | Opcional | `groq_whisper` só se precisar em ruído extremo | **\$0,00 – \$2,00** |
| **Infraestrutura** | 1 VM interna + Totens | Servidor interno | **\$0,00** |
| **TOTAL (Variável + Assinatura 1 mês)** | | | **\$124,00 – \$131,00 USD** |

---

### Cenário C — Alto Volume / Múltiplos Totens (~120 atendimentos/dia = **600 atendimentos**)
| Item | Consumo Estimado | Plano / Recarga Recomendada | Custo Estimado (USD) |
| :--- | :--- | :--- | :---: |
| **ElevenLabs (TTS)** | ~630.000 créditos | **Plano Pro (\$99)** + top-up de créditos, ou **Plano Scale** (1,8M créditos) | **\$115,00 – \$299,00** |
| **Groq (LLM On-Demand)** | ~\$30,00 em tokens | **Crédito On-Demand** (com folga para picos simultâneos) | **\$45,00 – \$50,00** |
| **Infraestrutura** | VM interna / VPS | Servidor interno (ou VPS externa ~\$20) | **\$0,00 – \$20,00** |
| **TOTAL** | | | **\$160,00 – \$369,00 USD** |

---

## 5. Resumo Executivo para Aprovação

1. **Ambiente ideal:** PC/Totem com Chrome em Kiosk + microfone direcional USB + VM interna (`2 vCPU / 4 GB RAM`) com HTTPS fixo.
2. **Orçamento recomendado (Cenário B — até 300 atendimentos na semana com folga e sem travamentos):**
   - **APIs de IA (1 mês de operação do evento):** **~\$125 a \$131 USD** (aprox. **R\$ 720 – R\$ 790** dependendo do câmbio/IOF).
   - **Custo unitário médio por colaborador atendido:** **~\$0,42 USD** (ElevenLabs + Groq somados).
3. **Contingência já pronta no código:**
   - Se a Groq oscilar: troca automática para chave reserva / fallback de modelo mantendo 100% do histórico (e opção `LiteLLM` interno).
   - Se o ElevenLabs atingir cota: chave reserva automática + opção `edge_tts` gratuito.
   - Se o STT do navegador sofrer com ruído: chave pronta para ativar `groq_whisper` (`whisper-large-v3-turbo`).

---

## 6. Alternativa: Rodar 100% em Servidor Dedicado / VPS (Sem Groq e Sem ElevenLabs)

É tecnicamente possível rodar tudo em infraestrutura própria usando o modo `local` já suportado pelo projeto (`Faster-Whisper` + `Ollama/vLLM` + `Piper/Kokoro`), **desde que a VPS tenha GPU dedicada**:

### 6.1. Por que precisa de GPU (e não VPS comum de CPU)
- Em VPS apenas com **CPU**, modelos de 20B–27B (como vimos nos testes com `gemma4-26b-cpu` e `Ollama`) levam dezenas de segundos por turno — inviável para voz em tempo real.
- Para responder abaixo de ~2 s com streaming, é necessário pelo menos **1 GPU com 24 GB de VRAM** (ex.: **NVIDIA RTX 4090**, **L4** ou **A10G**).

### 6.2. Custo Estimado de VPS com GPU (24 GB VRAM)
| Provedor / Instância | Preço por Hora | Só nas 50h do Evento (5 dias x 10h) | Ligada 24/7 no Mês |
| :--- | :---: | :---: | :---: |
| **RunPod — RTX 4090 (Community)** | ~\$0,34 / h | **~\$17 USD** | ~\$248 / mês |
| **RunPod — NVIDIA L4 / 4090 (Secure)** | ~\$0,59 – \$0,89 / h | **~\$30 – \$45 USD** | ~\$430 – \$650 / mês |
| **AWS EC2 (`g6.xlarge` L4 / `g5.xlarge` A10G)** | ~\$0,97 – \$1,21 / h | **~\$50 – \$60 USD** | ~\$708 – \$883 / mês |

### 6.3. Prós, Contras e Veredito Executivo
- **Prós:** independência total de limites de tokens/TPM externos, dados 100% sob controle na sua máquina e custo fixo previsível por hora.
- **Contras críticos:**
  1. **Qualidade da Voz (principal gargalo):** sem o ElevenLabs, as opções locais já testadas (`Piper pt_BR-dii-high` e `Kokoro`) tiveram avaliação **Mediana/Ruim** e **Ruim/Horrível** em naturalidade PT-BR; vozes neurais locais melhores (ex.: XTTS-v2) consomem mais VRAM e aumentam a latência.
  2. **Complexidade operacional:** exige configurar e monitorar GPU, drivers CUDA, vLLM/Ollama e servidor TTS no evento (vs. APIs prontas).
- **Recomendação:**
  - Para **melhor experiência no evento**, manter **ElevenLabs (\$99) + Groq (~\$25–30)** continua mais barato que uma VPS GPU 24/7 e com voz muito superior.
  - Se o objetivo for **privacidade / zero dependência da Groq**, o melhor meio-termo é rodar **LLM em GPU dedicada (ligada só nas 50h do evento: ~\$17–45 USD na RunPod, ou servidor interno com GPU) + ElevenLabs (\$99)** para a voz.

