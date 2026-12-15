# Como Ensinamos um Totem a Conversar em Menos de 1 Segundo

**Uma história em dados reais · Projeto 3totem-realtime**  
*Experimentos reais de 20/11/2026 a 07/12/2026 · Custos oficiais atualizados em 11/12/2026 (US$ 1 = R$ 5,75)*

---

## Resumo dos Resultados

| Métrica | Resultado | Destaque |
| :--- | :--- | :--- |
| **1º Som no Ar** | **860 ms** | Meta de menos de 1 segundo batida na média |
| **Melhor Cognição** | **Qwen 3.8 (27B)** | ~320 ms na 1ª frase, direto e natural |
| **Voz Mais Humana** | **ElevenLabs — Jessica** | Flash v2.5 (540 ms), calorosa e expressiva |
| **Custo por Conversa** | **R$ 0,30** | US$ 0,052 para ~7 turnos completos |

---

## Capítulo 1: O Desafio do Silêncio Chato (Como Funciona o Real-Time)

Imagine conversar com alguém que, toda vez que você faz uma pergunta, olha para o teto em silêncio por 15 segundos antes de abrir a boca. Era exatamente isso que acontecia no começo quando tentamos usar robôs tradicionais: eles esperavam o cérebro escrever a resposta inteira para só depois começar a fabricar a voz.

Para resolver isso, criamos uma **linha de montagem em tempo real**. Em vez de esperar o texto completo, assim que o cérebro escreve a **primeira frase curta**, ela já vai direto para a boca falar — enquanto o cérebro continua escrevendo o resto ao mesmo tempo!

```
1. OUVIDO (STT)          2. CÉREBRO (LLM)         3. BOCA (TTS)            1º SOM NO AR
Web Speech API    --->   Groq solta 1ª frase  ---> ElevenLabs Flash   --->   860 ms
~0 ms (Na hora)          +320 ms                   +540 ms                  (Meta < 1.000 ms)
```

O segredo do tempo real é simples: **ouvir, pensar e falar acontecem em paralelo, frase por frase.** Enquanto a primeira frase já sai na caixa de som, o restante da resposta é fabricado junto, sem pausas secas.

---

## Capítulo 2: Qual IA Responde Mais Rápido?

Colocamos as combinações de IA na pista de corrida para responder a duas perguntas: **quanto tempo demora até o primeiro som sair** (o que o humano sente na hora) e **quanto tempo leva o turno completo** (incluindo momentos de fila nos servidores).

Nos testes com **112 turnos normais**, a diferença entre modelos feitos para tempo real e modelos feitos para tarefas pesadas ficou clara:

| Combinação de IA | Tempo até o 1º Som | Veredito de Velocidade |
| :--- | :--- | :--- |
| **Modo Offline (Kokoro-82M)** | **620 ms** | Mais rápido no áudio, mas com sotaque estrangeiro forte |
| **Voz Grátis Reserva (Edge TTS)** | **740 ms** | Excelente plano B gratuito, abaixo de 1 segundo |
| **Dupla Titular (Groq + ElevenLabs)** | **860 ms** | **A campeã no equilíbrio entre velocidade e voz humana** |
| **n8n (`gemini-2.5-flash`)** | **11,6 s** | Inviável para conversa ao vivo (picos de 22,1 s) |

* **A meta de menos de 1 segundo:** Apenas as combinações abaixo de **1.000 ms** parecem uma conversa natural. Nossa dupla titular (**Groq + ElevenLabs**) atingiu **860 ms** na média.
* **Por que o P95 e o P99 subiram?** Medindo o turno inteiro (não só o primeiro som), a mediana foi de **2.207 ms** e os 5% piores casos chegaram a **4.051 ms**. Quando houve congestionamento na API (erro 429, base de 388 turnos), o pico chegou a **16.009 ms**.
* **Os eliminados por lentidão:** O `gemini-2.5-flash` via n8n levou **11,6 segundos** na média por não fatiar a voz em tempo real, e o **VoiceStudio local** demorou **65 segundos** para gerar 7 segundos de fala.

---

## Capítulo 3: Qual IA Responde Melhor? (Melhor Cognição)

Não adianta falar rápido se o robô falar bobagem ou perder o fio da meada. Por isso, testamos **6 cérebros diferentes** para ver qual raciocina melhor em português sem travar a conversa:

| Cérebro (LLM) | Velocidade | Qualidade | O veredito da história |
| :--- | :--- | :--- | :--- |
| **Groq `qwen/qwen3.8-27b`** | ~320 ms | **Excelente** | **O vencedor para conversar.** Responde direto, curto e humano sem perder tempo. |
| **Groq `openai/gpt-oss-20b`** | ~400 ms | **Alta** | **O vencedor para organizar dados.** Extrai informações estruturadas (JSON) sem errar o formato. |
| **Groq `openai/gpt-oss-120b`** | Média | **Boa** | Modelo maior e inteligente, mas mais lento que o Qwen 27B para bater papo ao vivo. |
| **LiteLLM `gemma4-26b-cpu`** | ~1.800 ms | **Excelente** | Pensa muito bem e roda dentro de casa, mas sem GPU demora quase 2 segundos só para começar. |
| **n8n `gemini-2.5-flash`** | 11,6 s | **Muito Boa** | Excelente para automações em texto nos bastidores, mas lento demais para conversar por voz. |
| **Ollama `llama3.2:3b`** | Lento (CPU) | **Mediana** | Funciona 100% sem internet, mas dá respostas genéricas e erra mais na organização de dados. |

### E para ouvir? Web Speech API vs. Groq Whisper
O ouvido nativo do navegador (**Web Speech API**) é o campeão em lugares calmos porque entende na hora (**~0 ms** e grátis). Mas se o Totem for para um evento barulhento, o **Groq Whisper Turbo** (`whisper-large-v3-turbo`) escuta muito melhor no meio do ruído por apenas **US$ 0,04/hora**.

---

## Capítulo 4: Qual IA Fala Mais Parecido com um Humano?

Chegou a hora do teste mais importante para quem está na frente do Totem: fechar os olhos e perguntar *"isso parece uma pessoa de verdade ou um robô de caixa eletrônico?"*. Testamos **8 vozes**:

| Voz Testada | Naturalidade | Velocidade | Como ela soou na prática |
| :--- | :--- | :--- | :--- |
| **ElevenLabs — Jessica** (`eleven_flash_v2_5`) | **Ótima** | **540 ms** | **A grande campeã.** Voz calorosa, expressiva e simpática em português, com entonação natural entre as frases. |
| **ElevenLabs — Sarah** | **Boa** | ~540 ms | Muito clara e confiante, mas soou séria e institucional demais para um diálogo leve. |
| **OpenAI TTS — `alloy`** | **Boa** | Superior | Boa dicção, porém demora mais para soltar o áudio que o ElevenLabs Flash (e o `tts-1` será descontinuado em 06/01/2027). |
| **Edge TTS — Thalita** | **Boa / Média** | **740 ms** | **O melhor Plano B gratuito.** Boa fluência em português e 100% de estabilidade, sendo apenas um pouco robótica. |
| **Edge TTS — Francisca** | **Mediana** | ~740 ms | Ritmo mecânico e padrão, sem muita variação de emoção. |
| **Piper (Local ONNX)** | **Média / Ruim** | Rápido | Roda offline, mas tem som metálico e sem expressividade. |
| **Kokoro-82M (Local)** | **Ruim / Horrível** | 620 ms | Muito rápido offline, mas fala português com um sotaque estrangeiro muito forte. |
| **Navegador / VoiceStudio** | **Ruim / Inviável** | 65 s (VS) | O navegador soa sintético antigo; o VoiceStudio levou 65 s para fazer 7 s de áudio. |

---

## Capítulo 5: Quanto Custa Manter Esse Amigo Robô?

Consultando as tabelas oficiais em **11/12/2026** (dólar a **R$ 5,75**), descobrimos um fato curioso: **a voz custa quatro vezes mais que o cérebro!** Uma conversa completa (~7 turnos, ~1.050 caracteres falados) custa **US$ 0,052 (R$ 0,30)**, divididos assim:

* **Cérebro (19% do custo) — R$ 0,06 por conversa na Groq:**  
  O `qwen3.8-27b` (US$ 0,80 entrada / US$ 4,00 saída por 1M tokens) custa **R$ 0,048**. O auxiliar `gpt-oss-20b` (US$ 0,17 / US$ 0,36) custa só **R$ 0,009**.
* **Voz Humana (81% do custo) — R$ 0,24 por conversa no ElevenLabs:**  
  O modelo `flash_v2_5` cobra US$ 0,04 por 1.000 caracteres (0,5 crédito/caractere). O plano Free dá 10.000 créditos (~20 mil caracteres).

### Projeção de Custo Mensal por Volume

| Volume de Uso | Groq + ElevenLabs (Titular) | Groq + OpenAI TTS-1 | Econômico (Groq + Edge TTS) |
| :--- | :--- | :--- | :--- |
| **50 conversas/mês** (~2 por dia) | **R$ 15** | R$ 7 | **R$ 3** |
| **200 conversas/mês** (~10 por dia) | **R$ 60** | R$ 30 | **R$ 11** |
| **1.000 conversas/mês** (~50 por dia) | **R$ 299** | R$ 148 | **R$ 57** |

Nos testes reais entre 20/11 e 07/12/2026, o gasto total registrado na Groq foi de apenas **US$ 1,38** e o ElevenLabs consumiu **10,1K créditos** (19 minutos de áudio). Se ativar o ouvido Groq Whisper Turbo em eventos barulhentos, soma só **+R$ 0,006** por conversa; se usar o Plano B (Edge TTS), o custo cai para **R$ 0,06**.

---

## Capítulo 6: O Final Feliz (Recomendação & Próximos Passos)

Durante os testes, enfrentamos um gargalo claro: nos horários de pico, **1,8% das falas falharam com erro 429** porque os dois cérebros competiam pela mesma fila na Groq. A solução foi separar os modelos em filas distintas (`qwen3.8-27b` de um lado e `gpt-oss-20b` do outro), dobrando a capacidade para **16.000 TPM por chave** com chaves reserva automáticas.

> **A Receita Vencedora (Resumo em 1 Frase):**  
> Para melhor experiência humana: **Web Speech** (ouvido) + **Groq com Qwen 3.8 27B e GPT-OSS 20B** (cérebro) + **ElevenLabs Jessica Flash v2.5** (voz) = **860 ms e R$ 0,30 por conversa**. Se precisar de custo mínimo, troque a voz para **Edge TTS** (R$ 0,06); se houver barulho, troque o ouvido para **Groq Whisper Turbo** (+R$ 0,006).

### 4 Passos para Deixar o Próximo Capítulo Ainda Melhor
1. **Guardar falas repetidas no disco (Cache de Áudio):** Saudações e despedidas fixas tocam em **0 ms** e economizam créditos do ElevenLabs.
2. **Trocar de chave antes da fila encher:** Alternar para a chave reserva da Groq preventivamente, evitando os picos raros de 4 s a 16 s.
3. **Ouvido inteligente para ambientes ruidosos:** Ligar o `whisper-large-v3-turbo` automaticamente se o microfone do navegador falhar no barulho.
4. **Avisar antes de acabar os créditos:** Mostrar um alerta discreto no painel quando a chave do ElevenLabs passar de 80% de uso.

---

### Fontes Oficiais Consultadas (Preços em 11/12/2026)
* Groq Models & Pricing: https://console.groq.com/docs/models
* Groq Whisper Large v3: https://console.groq.com/docs/model/whisper-large-v3
* ElevenLabs Plans & API Pricing: https://elevenlabs.io/pricing e https://elevenlabs.io/pricing/api
* OpenAI TTS-1 Pricing: https://developers.openai.com/api/docs/models/tts-1
* Google Gemini API Pricing: https://aistudio.google.com/docs/pricing
