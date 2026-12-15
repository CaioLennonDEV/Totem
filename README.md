# Projeto Totem

Estrutura unificada dos projetos do Totem:

- **`robo-vr/`** — Projeto do robô em Realidade Virtual (VR), cena 3D (`robo_v1.glb`), servidor e túnel.
- **`api-fastapi/`** — API legada em Python/FastAPI para áudio e modelos.
- **`ia-realtime/`** — Sistema principal de IA em tempo real:
  - `ia-realtime/backend/` — **Lógica da IA** (orquestração, LLM, STT/TTS).
  - `ia-realtime/frontend/` — **Front da IA** (interface visual do Totem).
