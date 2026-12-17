# Como Transformamos o Totem em uma Conversa de Verdade (Etapa 2)

**Uma história em dados reais · Projeto Totem (API + Interface)**  
*Atualizado em 16/12/2026*

---

## Resumo Rápido do que Evoluiu

| O que mudamos | Antes (Etapa 1) | Agora (Etapa 2) |
| :--- | :--- | :--- |
| **Visual na Tela** | Menu técnico e caixas ocupando a tela | Tela limpa com **legenda palavra por palavra** e logo que encolhe quando o texto cresce |
| **Quando o Usuário Trava** | A IA só falava duas opções no áudio | **2 Cards Grandes** aparecem dos lados da logo para escolher na voz ou no toque |
| **Jeito de Conversar** | Parecia formulário (repetia perguntas) | **Papo natural**: deduz o ganho, não repete o que já foi dito e respeita correções |
| **Despedida** | Encerrava rápido demais | **Contagem de 10 segundos** com barra de progresso e bloqueio automático do microfone |
| **Memória de Testes** | Só tempos de resposta | **Histórico completo** gravando cada fala e qual modelo de IA respondeu |

---

## Capítulo 1: A Tela Limpa que Acompanha a Voz

No primeiro relatório, o Totem já falava em menos de 1 segundo, mas a tela ainda parecia um painel de controle cheio de botões.

Tiramos o menu da frente e colocamos **legendas cinéticas**: as palavras aparecem uma por uma no ritmo da fala e, no final, somem na ordem inversa (da última até a primeira). Quando a resposta fica longa, a logo de partículas sobe e diminui suavemente para nunca cobrir o texto.

---

## Capítulo 2: Como a IA Pensa por Dentro (Juiz e Mentor)

Por trás da tela limpa, o motor interno da IA funciona com **dois cérebros trabalhando em dupla** a cada fala sua:

```mermaid
flowchart LR
    A["1. Você fala"] --> B["2. O Juiz (gpt-oss-20b)<br/>Preenche a ficha da ideia<br/>e cria 2 cards se travar"]
    B --> C["3. O Mentor (minimax-m2.7)<br/>Responde em até 2 frases curtas<br/>como um colega de trabalho"]
    C --> D["4. Voz + Tela<br/>Áudio humano + Legenda cinética"]
```

### O que cada cérebro faz:
- **O Juiz (`openai/gpt-oss-20b`):** lê o histórico, preenche a ficha estruturada com os **5 pontos da ideia** (a ideia, o problema, o maior ganho, como é hoje e o que fazer diferente) e evita que a IA faça perguntas repetidas. Quando você diz *"não sei"*, ele escolhe **2 caminhos curtos** que viram os **2 cards grandes** na tela.
- **O Mentor (`minimaxai/minimax-m2.7`):** conversa em até 2 frases curtas (até 35 palavras), sem termos corporativos difíceis (como *"dor"* ou *"gargalo"*), foca em problemas reais do trabalho e respeita quando você corrige algo antes de encerrar.

### Velocidade na Etapa 2 (Testes Reais de 15/12/2026)

| Etapa | Tempo Médio Medido | O que mudou |
| :--- | :--- | :--- |
| **1º Som no Ar (Etapa 1 — Qwen 3.8)** | **860 ms** | Foco máximo em velocidade |
| **1º Som no Ar (Etapa 2 — MiniMax M2.7)** | **1.646 ms a 2.072 ms** | Foco em conversa mais humana e sem repetições |

---

## Capítulo 3: Bateria de Testes (8 Agentes Simulados + Usuários Reais)

Para garantir que o Totem não falhe na frente de ninguém, rodamos **8 agentes de teste simultâneos** (2 para cada tipo de pessoa que pode chegar no Totem), além de testes reais com **Natália (TI)**, **Pedro (Atendimento)**, **Patrícia (Projetos)**, **Joana (Navegação)** e **Caio (Financeiro/Atendimento)**.

### Quem testou e quais situações foram simuladas

| Tipo de Usuário | Agentes / Pessoas Testadas | Situação Simulada | Nota Final (Após Ajustes) |
| :--- | :--- | :--- | :---: |
| **Chegou com Ideia** | Lucas (Faturamento) e Pedro (Atendimento) | Automatizar conferência de guias médicas e acompanhar pedidos de compra (incluindo correção no meio) | **5,0 / 5** e **4,8 / 5** |
| **Chegou só com Problema** | Natália (TI) e Mariana (Central de Guias) | Lentidão no Protheus travando o computador e pedidos perdidos no chat interno | **4,5 / 5** e **4,5 / 5** |
| **Chegou sem Ideia** | Rafael (Comercial), Carla (Financeiro) e Patrícia (Projetos) | Disseram *"não sei o que trazer"* e testaram os 2 cards de sugestão na tela | **5,0 / 5** e **4,5 / 5** |
| **Chegou com Ideia Maluca** | Bruno (Logística) e Júlia (Recepção) | *"Drone para levar café pro chefe"* e *"teletransporte na fila da recepção"* | **5,0 / 5** e **4,0 / 5** |
| **Caso Complexo Real** | Joana (Navegação) | Aviso inteligente para travar alta do paciente quando falta oxigênio ou papelada | **Concluído em 6 turnos** |

### Erros Encontrados nos Testes e Como Corrigimos

| Erro Encontrado | O que acontecia na prática | Como foi corrigido |
| :--- | :--- | :--- |
| **Mistura de conversas simultâneas** | Quando vários testes rodavam juntos, os nomes e assuntos se misturavam | Cada conversa passou a ser isolada pelo seu próprio identificador do início ao fim |
| **Encerrava antes da hora ou sem confirmar** | A IA fechava a conversa sem pedir *"Posso registrar assim?"* ou entregava cartão com campo em branco (`—`) | Criamos uma trava que só libera o cartão final quando todos os 5 pontos estão preenchidos e o usuário confirma |
| **Sugestões difíceis ou repetição de perguntas** | Sugeria termos técnicos pesados e repetia *"onde e como testar"* mesmo após a pessoa responder | Simplificamos as regras para sugerir apenas soluções pé no chão e pular o que já foi respondido |
| **Ideias malucas levadas a sério** | Respondia *"legal a ideia!"* para o drone de café | Ajustamos para reagir com bom humor em 1 frase e puxar direto para um problema real do setor |
| **Cards vazios ou repetidos** | Quando a pessoa rejeitava as opções, os cards não apareciam ou repetiam as mesmas duas ideias | O Juiz agora é obrigado a gerar 2 opções novas do setor e nunca repetir as rejeitadas |

**Resultado final:** **8 de 8 agentes aprovados** nas 4 possibilidades, fechando o cartão completo sem travamentos.

---

## Capítulo 4: Onde Testamos vs. Onde Vai Rodar de Verdade

| Ambiente | Status Atual | Como vai funcionar |
| :--- | :--- | :--- |
| **Computador (Desktop)** | **100% testado e funcionando** | Fica escondido na rede rodando o motor da IA |
| **Cabine Preta (TV + Raspberry Pi 3)** | **Planejado para a Etapa 2** | Liga na TV via cabo HDMI em **modo tela cheia travada** (só aparece o Totem, sem barra do sistema) |
| **Microfone USB + Botão Físico** | **Planejado para a Etapa 2** | Plugados direto no Raspberry Pi 3 para captação limpa |

> **Por que não rodar tudo dentro do Raspberry Pi 3?**  
> O Raspberry Pi 3 tem apenas 1 GB de memória. Deixando ele só como "tela + microfone + botão" e o computador na rede cuidando da IA, tudo roda liso sem travar.

---

## Capítulo 5: Equipamentos, Prazo e Plano B (Etapa 2)

### Quanto tempo precisamos? **3 a 5 dias úteis**

| Frente de Trabalho | Tempo Estimado | O que será feito na prática |
| :--- | :--- | :--- |
| **1. Prompt e Fluxo da API** | **1 a 2 dias** | Ajuste fino final dos estágios, testes com perguntas reais e validação do histórico |
| **2. Integração no Dispositivo** | **2 a 3 dias** | Configurar o modo tela cheia travada, calibrar o microfone USB no ambiente e ligar o botão físico |

### Checklist de Equipamentos (Cabine Preta)

| Equipamento | Para que serve | Status / Quem fornece |
| :--- | :--- | :--- |
| **1 TV comum + Cabo HDMI** | Mostrar a interface do Totem | Já disponível / Separar para a cabine |
| **1 Raspberry Pi 3 Model B** *(ou Mini PC)* | Abrir a tela do Totem em tela cheia travada | Já disponível (`Pi 3 Model B v1.2`) |
| **1 Microfone USB de mesa** | Ouvir quem está na cabine | Separar / Testar captação |
| **1 Botão físico na mesa** | Apertar para falar/enviar sem ruído | Precisa separar/montar (plaquinha USB/GPIO) |
| **1 Notebook / PC na rede** | Rodar o cérebro da IA | Já disponível |

### Se der problema no evento, o que fazemos? (Plano B)

| Risco | Como resolvemos na hora |
| :--- | :--- |
| **Queda de Wi-Fi entre Pi 3 e Notebook** | Ligar os dois por cabo de rede direto (ou usar o próprio Notebook direto na TV via HDMI) |
| **Barulho alto atrapalhando o microfone** | O **botão físico** na mesa garante que o Totem só ouça quando a pessoa apertar para falar |
| **Falta de créditos na voz principal** | Troca automática para a voz reserva gratuita (**Edge TTS**) em 1 clique |

### Critérios de Aceite (Quando a Etapa 2 está "Pronta")
- **5 conversas completas seguidas** na Cabine Preta sem travar e com o cartão final salvo corretamente no banco.
- **Tempo de resposta confortável** (abaixo de 2 segundos para o 1º som) e microfone bloqueado automaticamente após os 10 segundos de despedida.

---

## Capítulo 6: Custo por Interação, Quantos Testes Cabem e Gastos Totais

*(Baseado nos preços oficiais já levantados em 11/12/2026 com dólar a R$ 5,75)*

### Quanto custa cada conversa completa (~7 turnos)?
- **Com Voz Humana (ElevenLabs Flash + Groq):** **~R$ 0,30 por conversa** (US$ 0,052).
- **Modo Econômico (Edge TTS gratuita + Groq):** **~R$ 0,06 por conversa**.

### Quantos testes conseguimos fazer?

| Plano / Orçamento | Quantidade de Conversas Completas | Custo Estimado |
| :--- | :--- | :--- |
| **Plano Gratuito (ElevenLabs Free — 10 mil créditos)** | **~19 conversas completas** | **R$ 0,00** |
| **Plano Starter (ElevenLabs — US$ 6/mês)** | **~57 conversas completas/mês** | **~R$ 35/mês** |
| **100 a 200 conversas/mês (evento/operação)** | **100 a 200 conversas** | **R$ 30 a R$ 60/mês** |

### Quantos Totens e qual o gasto total da Etapa 2?
- **Quantidade:** **1 Totem (Cabine Preta)** para validação inicial.
- **Opção A (Com Raspberry Pi 3 + peças novas):** se já tivermos a TV, o Raspberry Pi 3 e o Notebook, o custo fica apenas no **Microfone USB (~R$ 150–250)** + **Botão físico USB (~R$ 30–60)** = **~R$ 200 a R$ 310**.
- **Opção B (Custo Zero de Equipamento — Só Notebook + TV do Setor):** podemos dispensar o Raspberry Pi 3 e ligar **apenas o Notebook** direto na **TV que já temos no setor** via HDMI (economicamente melhor). Como o Notebook tem **entrada USB-C**, podemos usar o **microfone de lapela da Inovação** ou um microfone sobrando do **Suporte** (verificando apenas se precisa de chamado/solicitação para a equipe), sem gerar nenhum custo de equipamento.
- **Gasto mensal de IA:** **~R$ 35 a R$ 60/mês** para operar normalmente (ou **R$ 6 a R$ 11/mês** se usar a voz gratuita Edge TTS).

---

### Fontes Oficiais Consultadas
* Groq Models & Pricing: https://console.groq.com/docs/models
* ElevenLabs Plans & API Pricing: https://elevenlabs.io/pricing
