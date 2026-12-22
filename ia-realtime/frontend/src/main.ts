import './style.css';
import { createAnimationRenderer } from './animations/particlesRenderer';
import { AnimationRenderer } from './animations/types';
import { AudioEngine } from './audio/audioEngine';
import { HandTracker } from './vision/handTracker';
import { DEFAULT_CONFIG, TotemConfig, TotemState } from './types/config';
import {
  DEFAULT_PERSONA_ID,
  PERSONAS,
  PERSONAS_ENABLED,
  PersonaId,
  PersonaOption,
} from './types/personas';
import {
  DiagData,
  MatrixData,
  TotemClient,
  TtsProviderChoice,
  fetchTotemConfig,
  getDefaultWsUrl,
} from './ws/totemClient';

const STATE_LABELS: Record<TotemState, string> = {
  idle: 'Dormindo (Idle)',
  listening: 'Ouvindo você...',
  thinking: 'Pensando...',
  speaking: 'Totem Falando',
};

const SAMPLE_PHRASES = [
  'Olá! Que bom ver você por aqui. Como posso ajudar hoje?',
  'Tudo pronto por aqui! Estou ouvindo e respondendo em tempo real.',
  'Pode falar comigo naturalmente. Se quiser me interromper, é só começar a falar.',
];

function getElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required element #${id}`);
  }
  return el as T;
}

function stripAccents(text: string): string {
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function matchWakeWord(
  transcript: string,
  wakePhrase: string,
): { matched: boolean; cleaned: string } {
  const phraseWords = stripAccents(wakePhrase).toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (phraseWords.length === 0) {
    return { matched: true, cleaned: transcript.trim() };
  }

  const tokens: Array<{ norm: string; start: number; end: number }> = [];
  const wordRegex = /[\p{L}\p{N}_]+/gu;
  let m: RegExpExecArray | null = wordRegex.exec(transcript);
  while (m !== null) {
    const norm = stripAccents(m[0]).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (norm) {
      tokens.push({ norm, start: m.index, end: m.index + m[0].length });
    }
    m = wordRegex.exec(transcript);
  }

  if ((phraseWords as string[]).includes('lari')) {
    const lariVariants = new Set(['lari', 'lary', 'larry', 'larissa']);
    const greetingsBefore = new Set(['oi', 'ola', 'e', 'ai', 'ae', 'eae', 'fala', 'ei', 'hey', 'alo']);
    const checkAfter = new Set(['ta', 'esta', 'voce', 'vc', 'ai', 'aqui', 'on', 'online', 'acordada', 'pronta']);
    for (let i = 0; i < tokens.length; i++) {
      if (lariVariants.has(tokens[i].norm)) {
        let startTok = i;
        while (startTok > 0 && greetingsBefore.has(tokens[startTok - 1].norm)) {
          startTok--;
        }
        let endTok = i;
        while (endTok + 1 < tokens.length && checkAfter.has(tokens[endTok + 1].norm)) {
          endTok++;
        }
        const before = transcript.slice(0, tokens[startTok].start).trim();
        const after = transcript.slice(tokens[endTok].end).replace(/^[\s,.;:!?-]+/, '').trim();
        const remainder = [before, after].filter(Boolean).join(' ').trim();
        return { matched: true, cleaned: remainder };
      }
    }
    return { matched: false, cleaned: transcript.trim() };
  }

  for (let i = 0; i <= tokens.length - phraseWords.length; i++) {
    let ok = true;
    for (let k = 0; k < phraseWords.length; k++) {
      const target = phraseWords[k];
      const actual = tokens[i + k].norm;
      const isTotemVariant =
        target === 'totem' && (actual === 'totem' || actual === 'toten' || actual === 'tottem' || actual === 'tolten');
      if (actual !== target && !isTotemVariant) {
        ok = false;
        break;
      }
    }
    if (ok) {
      const startIdx = tokens[i].start;
      const endIdx = tokens[i + phraseWords.length - 1].end;
      const before = transcript.slice(0, startIdx).trim();
      const after = transcript.slice(endIdx).replace(/^[\s,.;:!?-]+/, '').trim();
      const remainder = [before, after].filter(Boolean).join(' ').trim();
      return { matched: true, cleaned: remainder || 'Olá!' };
    }
  }

  return { matched: false, cleaned: '' };
}

const HESITATION_OR_DANGLING_WORDS = new Set([
  'e',
  'eh',
  'hm',
  'hmm',
  'ahn',
  'uhm',
  'tipo',
  'assim',
  'entao',
  'bom',
  'olha',
  'perai',
  'espera',
  'calma',
  'ou',
  'mas',
  'porque',
  'que',
  'de',
  'do',
  'da',
  'dos',
  'das',
  'para',
  'pra',
  'pro',
  'com',
  'em',
  'no',
  'na',
  'nos',
  'nas',
  'um',
  'uma',
  'o',
  'a',
  'os',
  'as',
  'meu',
  'minha',
  'seu',
  'sua',
]);

function isGoodbyePhrase(text: string): boolean {
  const norm = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\w\s]/g, ' ')
    .trim();
  const words = norm.split(/\s+/).filter(Boolean);
  if (words.length === 0) return false;
  if (/\b(tchau|xau|adeus|bye(\s+bye)?|ate logo)\b/.test(norm) && words.length <= 6) {
    return true;
  }
  return words.length <= 4 && /\b(ate mais|falou|sair|encerrar)\b/.test(norm);
}

function isHesitationOrIncomplete(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (trimmed.endsWith(',') || trimmed.endsWith('...')) {
    return true;
  }
  const normalizedWords = stripAccents(trimmed).toLowerCase().match(/[a-z0-9]+/g);
  if (!normalizedWords || normalizedWords.length === 0) {
    return false;
  }
  const lastWord = normalizedWords[normalizedWords.length - 1];
  if (/^e+$/.test(lastWord)) {
    return true;
  }
  return HESITATION_OR_DANGLING_WORDS.has(lastWord);
}

function stripTrailingFillers(text: string): string {
  return text.replace(/(?:\s+(?:é+|eh+|hm+|ahn+|uhm+))+[\s,.!?]*$/gi, '').trim();
}

async function bootstrap(): Promise<void> {
  const canvas = getElement<HTMLCanvasElement>('particles-canvas');
  const statusPill = getElement<HTMLElement>('status-pill');
  const statusDot = getElement<HTMLElement>('status-dot');
  const statusLabel = getElement<HTMLElement>('status-label');
  const ttfaBadge = getElement<HTMLElement>('ttfa-badge');
  const wakePrompt = getElement<HTMLElement>('wake-prompt');

  const quickControls = getElement<HTMLElement>('quick-controls');
  const quickMicBtn = getElement<HTMLButtonElement>('quick-mic-btn');
  const quickMicLabel = getElement<HTMLElement>('quick-mic-label');
  const quickTestBtn = getElement<HTMLButtonElement>('quick-test-btn');
  const quickStopBtn = getElement<HTMLButtonElement>('quick-stop-btn');

  const toggleHudBtn = getElement<HTMLButtonElement>('toggle-hud-btn');
  const hideHudBtn = getElement<HTMLButtonElement>('hide-hud-btn');
  const restoreHudBtn = getElement<HTMLButtonElement>('restore-hud-btn');
  const closeHudBtn = getElement<HTMLButtonElement>('close-hud-btn');
  const debugHud = getElement<HTMLElement>('debug-hud');

  const toggleDiagBtn = getElement<HTMLButtonElement>('toggle-diag-btn');
  const closeDiagBtn = getElement<HTMLButtonElement>('close-diag-btn');
  const diagResetBtn = getElement<HTMLButtonElement>('diag-reset-btn');
  const diagPanel = getElement<HTMLElement>('diag-panel');
  const diagStageBadge = getElement<HTMLElement>('diag-stage-badge');
  const diagUser = getElement<HTMLElement>('diag-user');
  const diagDor = getElement<HTMLElement>('diag-dor');
  const diagQuem = getElement<HTMLElement>('diag-quem');
  const diagLapidada = getElement<HTMLElement>('diag-lapidada');
  const diagIdeiaOk = getElement<HTMLElement>('diag-ideia-ok');
  const diagMvp = getElement<HTMLElement>('diag-mvp');
  const diagMvpOk = getElement<HTMLElement>('diag-mvp-ok');
  const diagCegos = getElement<HTMLElement>('diag-cegos');
  const diagFoco = getElement<HTMLElement>('diag-foco');
  const diagSteps = Array.from(document.querySelectorAll<HTMLElement>('.diag-step'));

  const toggleMatrixBtn = getElement<HTMLButtonElement>('toggle-matrix-btn');
  const closeMatrixBtn = getElement<HTMLButtonElement>('close-matrix-btn');
  const matrixCopyBtn = getElement<HTMLButtonElement>('matrix-copy-btn');
  const matrixPanel = getElement<HTMLElement>('matrix-panel');
  const matrixSubtitle = getElement<HTMLElement>('matrix-subtitle');
  const matrixCards = getElement<HTMLElement>('matrix-cards');

  const liveArtifacts = getElement<HTMLElement>('live-artifacts');
  const liveArtifactsStage = getElement<HTMLElement>('live-artifacts-stage');
  const liveArtifactsList = getElement<HTMLElement>('live-artifacts-list');

  const toggleAiInfoBtn = getElement<HTMLButtonElement>('toggle-ai-info-btn');
  const skipNextStageBtn = getElement<HTMLButtonElement>('skip-next-stage-btn');
  const skipFinalBtn = getElement<HTMLButtonElement>('skip-final-btn');
  const debugTextForm = getElement<HTMLFormElement>('debug-text-form');
  const debugTextInput = getElement<HTMLInputElement>('debug-text-input');
  const toggleTtsBtn = getElement<HTMLButtonElement>('toggle-tts-btn');
  const toggleTtsLabel = getElement<HTMLElement>('toggle-tts-label');
  const togglePersonasBtn = getElement<HTMLButtonElement>('toggle-personas-btn');
  const togglePersonasLabel = getElement<HTMLElement>('toggle-personas-label');
  const personaSelectOverlay = getElement<HTMLElement>('persona-select-overlay');
  const closePersonaBtn = getElement<HTMLButtonElement>('close-persona-btn');
  const personaGrid = getElement<HTMLElement>('persona-grid');
  const personaSpotlight = getElement<HTMLElement>('persona-spotlight');
  const personaPreviewParticles = getElement<HTMLElement>('persona-preview-particles');
  const personaPreviewVideoWrap = getElement<HTMLElement>('persona-preview-video-wrap');
  const personaPreviewVideo = getElement<HTMLVideoElement>('persona-preview-video');
  const personaPreviewMuteBtn = getElement<HTMLButtonElement>('persona-preview-mute-btn');
  const personaPreviewModelWrap = getElement<HTMLElement>('persona-preview-model-wrap');
  const personaPreviewModel = getElement<HTMLElement>('persona-preview-model');
  const personaPreviewCard = getElement<HTMLElement>('persona-preview-card');
  const personaPreviewIcon = getElement<HTMLElement>('persona-preview-icon');
  const personaPreviewBadge = getElement<HTMLElement>('persona-preview-badge');
  const personaHeroName = getElement<HTMLElement>('persona-hero-name');
  const personaHeroDesc = getElement<HTMLElement>('persona-hero-desc');
  const personaConfirmBtn = getElement<HTMLButtonElement>('persona-confirm-btn');
  const personaPrevBtn = getElement<HTMLButtonElement>('persona-prev-btn');
  const personaNextBtn = getElement<HTMLButtonElement>('persona-next-btn');
  const personaVideoStage = getElement<HTMLElement>('persona-video-stage');
  const personaIntroVideo = getElement<HTMLVideoElement>('persona-intro-video');
  const personaVideoLabel = getElement<HTMLElement>('persona-video-label');
  const personaVideoMuteBtn = getElement<HTMLButtonElement>('persona-video-mute-btn');
  const personaVideoChangeBtn = getElement<HTMLButtonElement>('persona-video-change-btn');
  const personaModelStage = getElement<HTMLElement>('persona-model-stage');
  const personaStageModel = getElement<HTMLElement>('persona-stage-model');
  const personaModelLabel = getElement<HTMLElement>('persona-model-label');
  const personaModelChangeBtn = getElement<HTMLButtonElement>('persona-model-change-btn');
  const closeAiInfoBtn = getElement<HTMLButtonElement>('close-ai-info-btn');
  const aiInfoRefreshBtn = getElement<HTMLButtonElement>('ai-info-refresh-btn');
  const aiInfoPanel = getElement<HTMLElement>('ai-info-panel');
  const aiInfoPipelineBadge = getElement<HTMLElement>('ai-info-pipeline-badge');
  const aiInfoContent = getElement<HTMLElement>('ai-info-content');

  const fpsCounter = getElement<HTMLElement>('fps-counter');
  const audioEnergyVal = getElement<HTMLElement>('audio-energy-val');

  const micBtn = getElement<HTMLButtonElement>('mic-btn');
  const micIndicator = getElement<HTMLElement>('mic-indicator');
  const micBtnText = getElement<HTMLElement>('mic-btn-text');
  const simulateSpeechBtn = getElement<HTMLButtonElement>('simulate-speech-btn');
  const bargeInBtn = getElement<HTMLButtonElement>('barge-in-btn');

  const inputCount = getElement<HTMLInputElement>('input-count');
  const valCount = getElement<HTMLElement>('val-count');
  const inputReactivity = getElement<HTMLInputElement>('input-reactivity');
  const valReactivity = getElement<HTMLElement>('val-reactivity');
  const inputSpeed = getElement<HTMLInputElement>('input-speed');
  const valSpeed = getElement<HTMLElement>('val-speed');
  const inputLink = getElement<HTMLInputElement>('input-link');
  const valLink = getElement<HTMLElement>('val-link');

  const wsUrlInput = getElement<HTMLInputElement>('ws-url-input');
  const wsConnectBtn = getElement<HTMLButtonElement>('ws-connect-btn');
  const wsStatusText = getElement<HTMLElement>('ws-status-text');
  const toastEl = getElement<HTMLElement>('toast-msg');
  const kineticCaptions = getElement<HTMLElement>('kinetic-captions');
  const kineticText = getElement<HTMLElement>('kinetic-text');
  const goodbyeTimerContainer = getElement<HTMLElement>('goodbye-timer-container');
  const goodbyeTimerLabel = getElement<HTMLElement>('goodbye-timer-label');
  const goodbyeTimerFill = getElement<HTMLElement>('goodbye-timer-fill');
  const choiceCardsOverlay = getElement<HTMLElement>('choice-cards-overlay');
  const choiceCard1 = getElement<HTMLButtonElement>('choice-card-1');
  const choiceCard1Text = getElement<HTMLElement>('choice-card-1-text');
  const choiceCard2 = getElement<HTMLButtonElement>('choice-card-2');
  const choiceCard2Text = getElement<HTMLElement>('choice-card-2-text');
  const toggleSttDebugBtn = getElement<HTMLButtonElement>('toggle-stt-debug-btn');
  const sttDebugBox = getElement<HTMLElement>('stt-debug-box');
  const sttDebugStatus = getElement<HTMLElement>('stt-debug-status');
  const sttDebugText = getElement<HTMLElement>('stt-debug-text');
  const toggleJsonDebugBtn = getElement<HTMLButtonElement>('toggle-json-debug-btn');
  const jsonDebugBox = getElement<HTMLElement>('json-debug-box');
  const closeJsonDebugBtn = getElement<HTMLButtonElement>('close-json-debug-btn');
  const jsonDebugContent = getElement<HTMLElement>('json-debug-content');
  const toggleHandBtn = getElement<HTMLButtonElement>('toggle-hand-btn');
  const handCursor = getElement<HTMLElement>('hand-cursor');

  const stateButtons = Array.from(document.querySelectorAll<HTMLButtonElement>('.state-btn'));

  let config: TotemConfig = structuredClone(DEFAULT_CONFIG);
  let serverState: TotemState = 'idle';
  let effectiveState: TotemState = 'idle';
  let smoothedEnergy = 0;
  let isSimulatingSpeech = false;
  let activeBrowserUtterances = 0;
  let speechTimer: number | null = null;
  let toastTimer: number | null = null;
  let animLoopId: number | null = null;
  let latestDiag: DiagData = { estagio: '0_chegada' };
  let latestMatrixText = '';
  let pendingTranscript = '';
  let turnCommitTimer: number | null = null;
  let isHudHidden = false;

  const showToast = (text: string): void => {
    if (isHudHidden) return;
    toastEl.textContent = text;
    toastEl.classList.remove('opacity-0');
    if (toastTimer !== null) {
      window.clearTimeout(toastTimer);
    }
    toastTimer = window.setTimeout(() => {
      toastEl.classList.add('opacity-0');
    }, 3000);
  };

  let kineticClearTimer: number | null = null;
  let kineticNextDelayMs = 0;
  let currentTurnSpokenText = '';

  const hideChoiceCards = (): void => {
    choiceCardsOverlay.classList.add('hidden');
  };

  const detectAndShowChoiceCards = (fullText: string): string => {
    return fullText;
  };

  const showChoiceCardsFromDiag = (c1?: string, c2?: string): void => {
    const opt1 = (c1 || '').trim();
    const opt2 = (c2 || '').trim();
    if (opt1.length >= 2 && opt2.length >= 2) {
      choiceCard1Text.textContent = opt1.charAt(0).toUpperCase() + opt1.slice(1);
      choiceCard2Text.textContent = opt2.charAt(0).toUpperCase() + opt2.slice(1);
      choiceCardsOverlay.classList.remove('hidden');
    } else {
      hideChoiceCards();
    }
  };

  choiceCard1.addEventListener('click', () => {
    const text = choiceCard1Text.textContent?.trim();
    if (!text) return;
    hideChoiceCards();
    audioEngine.clearPlaybackBuffer();
    clearStandaloneSpeech();
    clearKineticText();
    client.sendTextInput(text);
  });

  choiceCard2.addEventListener('click', () => {
    const text = choiceCard2Text.textContent?.trim();
    if (!text) return;
    hideChoiceCards();
    audioEngine.clearPlaybackBuffer();
    clearStandaloneSpeech();
    clearKineticText();
    client.sendTextInput(text);
  });

  const clearKineticText = (): void => {
    if (kineticClearTimer !== null) {
      window.clearTimeout(kineticClearTimer);
      kineticClearTimer = null;
    }
    kineticNextDelayMs = 0;
    currentTurnSpokenText = '';
    kineticText.innerHTML = '';
    kineticCaptions.classList.add('hidden');
    renderer.setCompact?.(false);
  };

  const animateOutKineticText = (): void => {
    const spans = Array.from(kineticText.querySelectorAll<HTMLElement>('.kinetic-word'));
    if (spans.length === 0) {
      clearKineticText();
      return;
    }
    const outWindowMs = Math.min(Math.max(spans.length * 70, 350), 1600);
    const stepMs = outWindowMs / spans.length;
    for (let i = spans.length - 1; i >= 0; i--) {
      const reverseIdx = spans.length - 1 - i;
      spans[i].style.setProperty('--token-delay', `${Math.round(reverseIdx * stepMs)}ms`);
      spans[i].classList.remove('kinetic-word');
      spans[i].classList.add('kinetic-word-out');
    }
    kineticClearTimer = window.setTimeout(() => {
      clearKineticText();
    }, Math.round(outWindowMs + 260));
  };

  const showKineticText = (text: string, append = false): void => {
    const words = text.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) return;

    if (!append) {
      clearKineticText();
      hideChoiceCards();
      currentTurnSpokenText = text.trim();
    } else {
      if (kineticClearTimer !== null) {
        window.clearTimeout(kineticClearTimer);
        kineticClearTimer = null;
      }
      currentTurnSpokenText = `${currentTurnSpokenText} ${text.trim()}`.trim();
    }

    const displayText = detectAndShowChoiceCards(text.trim());
    const displayWords = displayText.split(/\s+/).filter(Boolean);
    if (displayWords.length === 0) return;

    kineticCaptions.classList.remove('hidden');

    const activeWindowMs = Math.min(Math.max(displayWords.length * 165, 650), 4200);
    const totalChars = displayWords.reduce((sum, w) => sum + Math.max(w.length, 2), 0);
    let elapsedMs = append ? kineticNextDelayMs : 0;

    for (const word of displayWords) {
      const span = document.createElement('span');
      span.className = 'kinetic-word';
      span.textContent = word;
      span.style.setProperty('--token-delay', `${Math.round(elapsedMs)}ms`);
      kineticText.appendChild(span);

      const wordWeight = Math.max(word.length, 2) / totalChars;
      elapsedMs += activeWindowMs * wordWeight;
    }

    kineticNextDelayMs = elapsedMs + 140;

    if (kineticCaptions.getBoundingClientRect().height > window.innerHeight * 0.12) {
      renderer.setCompact?.(true);
    }
  };

  const updateSttDebug = (text: string, status: string): void => {
    sttDebugText.textContent = text;
    sttDebugStatus.textContent = status;
  };

  toggleSttDebugBtn.addEventListener('click', () => {
    const willShow = sttDebugBox.classList.contains('hidden');
    sttDebugBox.classList.toggle('hidden', !willShow);
    toggleSttDebugBtn.classList.toggle('border-cyan-400/60', willShow);
    toggleSttDebugBtn.classList.toggle('text-cyan-200', willShow);
  });

  toggleJsonDebugBtn.addEventListener('click', () => {
    const willShow = jsonDebugBox.classList.contains('hidden');
    jsonDebugBox.classList.toggle('hidden', !willShow);
    toggleJsonDebugBtn.classList.toggle('border-emerald-400/60', willShow);
    toggleJsonDebugBtn.classList.toggle('text-emerald-200', willShow);
  });
  closeJsonDebugBtn.addEventListener('click', () => {
    jsonDebugBox.classList.add('hidden');
    toggleJsonDebugBtn.classList.remove('border-emerald-400/60', 'text-emerald-200');
  });

  let handHoverTarget: HTMLButtonElement | null = null;
  let handHoverStart = 0;
  let handPinchWasDown = false;

  const clearHandHover = (): void => {
    choiceCard1.classList.remove('ring-4', 'ring-cyan-300/80');
    choiceCard2.classList.remove('ring-4', 'ring-emerald-300/80');
    handHoverTarget = null;
    handHoverStart = 0;
  };

  const handTracker = new HandTracker({
    onHandMove: (x, y, isPinching) => {
      handCursor.classList.remove('hidden');
      handCursor.style.left = `${x}px`;
      handCursor.style.top = `${y}px`;
      handCursor.style.transform = isPinching
        ? 'translate(-50%, -50%) scale(0.75)'
        : 'translate(-50%, -50%) scale(1)';
      renderer.setPointer?.(x, y, true);

      if (!choiceCardsOverlay.classList.contains('hidden')) {
        const hitCard = [choiceCard1, choiceCard2].find((card) => {
          const r = card.getBoundingClientRect();
          return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
        }) ?? null;

        if (hitCard) {
          if (handHoverTarget !== hitCard) {
            clearHandHover();
            handHoverTarget = hitCard;
            handHoverStart = performance.now();
            hitCard.classList.add('ring-4', hitCard === choiceCard1 ? 'ring-cyan-300/80' : 'ring-emerald-300/80');
          }
          const hoveredLongEnough = performance.now() - handHoverStart >= 900;
          const pinchedNow = isPinching && !handPinchWasDown;
          if (hoveredLongEnough || pinchedNow) {
            clearHandHover();
            hitCard.click();
          }
        } else {
          clearHandHover();
        }
      } else {
        clearHandHover();
      }
      handPinchWasDown = isPinching;
    },
    onHandLost: () => {
      handCursor.classList.add('hidden');
      renderer.setPointer?.(0, 0, false);
      clearHandHover();
      handPinchWasDown = false;
    },
    onStatus: (msg) => {
      showToast(msg);
    },
    onError: (msg) => {
      toggleHandBtn.classList.remove('border-cyan-400/60', 'text-cyan-200');
      showToast(`Erro na câmera/mão: ${msg}`);
    },
  });

  toggleHandBtn.addEventListener('click', () => {
    if (handTracker.isRunning) {
      handTracker.stop();
      toggleHandBtn.classList.remove('border-cyan-400/60', 'text-cyan-200');
      showToast('Rastreamento de mão desativado.');
    } else {
      toggleHandBtn.classList.add('border-cyan-400/60', 'text-cyan-200');
      void handTracker.start();
    }
  });

  const setHudHidden = (hidden: boolean): void => {
    isHudHidden = hidden;
    statusPill.style.display = 'none';
    quickControls.style.display = hidden ? 'none' : '';
    toggleJsonDebugBtn.style.display = hidden ? 'none' : '';
    toggleSttDebugBtn.style.display = hidden ? 'none' : '';
    restoreHudBtn.style.display = hidden ? '' : 'none';
    toastEl.style.display = hidden ? 'none' : '';
    if (hidden) {
      debugHud.classList.add('hidden');
      liveArtifacts.classList.add('hidden');
      jsonDebugBox.classList.add('hidden');
      sttDebugBox.classList.add('hidden');
      closePersonaSelect();
      toastEl.classList.add('opacity-0');
    }
  };

  config = await fetchTotemConfig('/api/config');
  document.body.style.backgroundColor = config.ui.background_color || '#05070d';

  inputCount.value = String(config.ui.particles.count);
  valCount.textContent = String(config.ui.particles.count);
  inputReactivity.value = String(config.ui.particles.voice_reactivity);
  valReactivity.textContent = config.ui.particles.voice_reactivity.toFixed(1);
  inputSpeed.value = String(config.ui.particles.base_speed);
  valSpeed.textContent = config.ui.particles.base_speed.toFixed(1);
  inputLink.value = String(config.ui.particles.link_distance);
  valLink.textContent = String(config.ui.particles.link_distance);

  wsUrlInput.value = getDefaultWsUrl('/ws/totem');

  // Mobile-first: keep full-screen particles unobstructed by default on small screens.
  const isMobile = window.matchMedia('(max-width: 767px)').matches;
  if (isMobile || !config.ui.show_debug_hud) {
    debugHud.classList.add('hidden');
  }

  const renderer: AnimationRenderer = createAnimationRenderer(config.ui.animation_mode);
  renderer.init(canvas, config.ui);
  renderer.start();

  const applyVisualState = (nextState: TotemState, ttfaMs: number | null = null): void => {
    effectiveState = nextState;
    document.body.dataset.totemState = nextState;
    renderer.setState(nextState);

    const hexColor = config.ui.particles.colors[nextState] ?? config.ui.particles.colors.idle;
    statusLabel.textContent = STATE_LABELS[nextState];
    statusDot.style.backgroundColor = hexColor;
    statusDot.style.boxShadow = `0 0 12px ${hexColor}`;

    quickStopBtn.classList.toggle('hidden', nextState !== 'speaking');

    if (ttfaMs !== null) {
      ttfaBadge.textContent = `TTFA: ${Math.round(ttfaMs)} ms`;
      ttfaBadge.classList.remove('hidden');
    }

    for (const btn of stateButtons) {
      const active = btn.dataset.state === nextState;
      btn.className = active
        ? 'state-btn py-2.5 sm:py-2 px-2 rounded-xl text-xs font-semibold bg-white/15 text-white border border-white/30 transition'
        : 'state-btn py-2.5 sm:py-2 px-2 rounded-xl text-xs font-medium bg-slate-800/70 text-slate-300 border border-white/5 hover:bg-slate-800 transition';
    }
  };

  const syncMicButtons = (active: boolean): void => {
    if (active) {
      micBtnText.textContent = 'Desativar Microfone';
      micIndicator.classList.add('animate-ping');
      quickMicLabel.textContent = 'Ouvindo';
      quickMicBtn.className =
        'h-12 sm:h-11 px-5 rounded-full flex items-center justify-center gap-2.5 text-sm font-semibold bg-cyan-400/30 ring-2 ring-cyan-400/60 active:scale-95 text-white border border-cyan-300/60 transition-all';
    } else {
      micBtnText.textContent = 'Ativar Microfone';
      micIndicator.classList.remove('animate-ping');
      quickMicLabel.textContent = 'Falar';
      quickMicBtn.className =
        'h-12 sm:h-11 px-5 rounded-full flex items-center justify-center gap-2.5 text-sm font-semibold bg-cyan-500/20 hover:bg-cyan-500/30 active:scale-95 text-cyan-200 border border-cyan-400/40 transition-all';
    }
  };

  const clearStandaloneSpeech = (): void => {
    if (typeof window.speechSynthesis !== 'undefined') {
      window.speechSynthesis.cancel();
    }
    activeBrowserUtterances = 0;
    isSimulatingSpeech = false;
    if (speechTimer !== null) {
      window.clearTimeout(speechTimer);
      speechTimer = null;
    }
  };

  const speakWithBrowserTts = (text: string, rate?: number): void => {
    const synth = window.speechSynthesis;
    if (!synth || !text.trim()) {
      return;
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = 'pt-BR';
    utterance.rate = rate ?? config.voice.tts_rate ?? 1.15;
    activeBrowserUtterances += 1;
    isSimulatingSpeech = true;
    applyVisualState('speaking');

    const finishUtterance = (): void => {
      activeBrowserUtterances = Math.max(0, activeBrowserUtterances - 1);
      if (activeBrowserUtterances === 0) {
        isSimulatingSpeech = false;
        const fallbackState: TotemState = audioEngine.isMicActive ? 'listening' : serverState;
        applyVisualState(fallbackState === 'speaking' ? 'idle' : fallbackState);
      }
    };
    utterance.onend = finishUtterance;
    utterance.onerror = finishUtterance;
    synth.speak(utterance);
  };

  interface LiveArtifactEntry {
    target: string;
    timer: number | null;
    card: HTMLElement;
    bodyEl: HTMLElement;
  }
  const liveArtifactCards = new Map<string, LiveArtifactEntry>();

  const clearLiveArtifacts = (): void => {
    for (const entry of liveArtifactCards.values()) {
      if (entry.timer !== null) {
        window.clearInterval(entry.timer);
      }
    }
    liveArtifactCards.clear();
    liveArtifactsList.innerHTML = '';
    liveArtifacts.classList.add('hidden');
  };

  const animateLiveArtifactText = (entry: LiveArtifactEntry, fullText: string): void => {
    if (entry.timer !== null) {
      window.clearInterval(entry.timer);
      entry.timer = null;
    }
    entry.target = fullText;
    const tokens = fullText.match(/\S+\s*/g) ?? [fullText];
    let idx = 0;
    entry.bodyEl.textContent = '▌';
    entry.timer = window.setInterval(() => {
      idx += 1;
      if (idx >= tokens.length) {
        if (entry.timer !== null) {
          window.clearInterval(entry.timer);
          entry.timer = null;
        }
        entry.bodyEl.textContent = fullText;
        return;
      }
      entry.bodyEl.textContent = `${tokens.slice(0, idx).join('')}▌`;
      liveArtifacts.scrollTop = liveArtifacts.scrollHeight;
    }, 38);
  };

  const renderLiveArtifacts = (data: DiagData): void => {
    if (isHudHidden) {
      liveArtifacts.classList.add('hidden');
      return;
    }
    const stage = data.estagio || '0_chegada';
    liveArtifactsStage.textContent = stage;
    if (stage === '4_cartao_final' || stage === '5_encerramento' || !matrixPanel.classList.contains('hidden')) {
      liveArtifacts.classList.add('hidden');
      return;
    }

    const userParts = [data.nome_usuario, data.setor_usuario].filter(Boolean);
    const fields: Array<[string, string, string]> = [
      ['user', 'Colaborador / Setor', userParts.join(' • ')],
      ['ideia', '1. A ideia', (data.dor || '').trim()],
      ['problema', '2. O problema', (data.ideia_lapidada || '').trim()],
      ['impacto', '3. O principal impacto', (data.quem_sofre || '').trim()],
      ['atual', '4. Como é atualmente', (data.pontos_cegos_auditados || '').trim()],
      ['melhoria', '5. O que poderia ser feito diferente', (data.solucao || '').trim()],
    ];

    const activeFields = fields.filter(([, , val]) => Boolean(val));
    if (activeFields.length === 0) {
      clearLiveArtifacts();
      return;
    }

    liveArtifacts.classList.remove('hidden');
    for (const [key, label, value] of activeFields) {
      let entry = liveArtifactCards.get(key);
      if (!entry) {
        const card = document.createElement('div');
        card.className = 'px-2.5 py-1.5 rounded-xl bg-slate-900/80 border border-white/10';
        const labelEl = document.createElement('div');
        labelEl.className = 'text-[10px] font-mono uppercase tracking-wider text-indigo-300/85';
        labelEl.textContent = label;
        const bodyEl = document.createElement('div');
        bodyEl.className = 'text-slate-100 leading-snug';
        card.append(labelEl, bodyEl);
        liveArtifactsList.appendChild(card);
        entry = { target: '', timer: null, card, bodyEl };
        liveArtifactCards.set(key, entry);
        liveArtifacts.scrollTop = liveArtifacts.scrollHeight;
      }
      if (entry.target !== value) {
        animateLiveArtifactText(entry, value);
      }
    }
  };

  const renderDiag = (data: DiagData): void => {
    latestDiag = { ...data };
    const stage = data.estagio || '0_chegada';
    diagStageBadge.textContent = stage;

    const stageIndexMap: Record<string, number> = {
      '0_chegada': 0,
      '1_entender': 1,
      '2_lapidar': 2,
      '3_mvp': 3,
      '4_cartao_final': 4,
      '5_encerramento': 4,
    };
    const activeIdx = stageIndexMap[stage] ?? 0;
    for (const stepEl of diagSteps) {
      const idx = Number(stepEl.dataset.step ?? 0);
      if (idx < activeIdx) {
        stepEl.className =
          'diag-step text-center py-1 rounded-lg text-[10px] font-mono bg-emerald-500/25 text-emerald-200 border border-emerald-400/40';
      } else if (idx === activeIdx) {
        stepEl.className =
          'diag-step text-center py-1 rounded-lg text-[10px] font-mono bg-indigo-500/35 text-white border border-indigo-400/60';
      } else {
        stepEl.className =
          'diag-step text-center py-1 rounded-lg text-[10px] font-mono bg-slate-900/70 text-slate-400 border border-white/5';
      }
    }

    const userParts = [data.nome_usuario, data.setor_usuario].filter(Boolean);
    diagUser.textContent = userParts.length > 0 ? userParts.join(' • ') : 'Aguardando identificação...';
    diagDor.textContent = data.dor || '—';
    diagQuem.textContent = data.quem_sofre || '—';
    diagLapidada.textContent = data.ideia_lapidada || '—';
    diagIdeiaOk.classList.toggle('hidden', !data.ideia_confirmada);
    diagMvp.textContent = data.solucao || '—';
    diagMvpOk.classList.toggle('hidden', !data.mvp_definido);
    diagCegos.textContent = data.pontos_cegos_auditados || '—';
    diagFoco.textContent = data.foco || 'Descobrir o nome, o setor e a ideia do colaborador.';
    showChoiceCardsFromDiag(data.caminho_1, data.caminho_2);
    renderLiveArtifacts(data);
    if (stage === '5_encerramento') {
      matrixPanel.classList.add('hidden');
      renderer.triggerWave?.(10000);
      startGoodbyeCountdown(10000);
    }
  };

  const renderMatrix = (data: MatrixData): void => {
    const userParts = [
      data.nome_usuario || latestDiag.nome_usuario,
      data.setor_usuario || latestDiag.setor_usuario,
    ].filter(Boolean);
    matrixSubtitle.textContent =
      userParts.length > 0 ? `Colaborador: ${userParts.join(' • ')}` : 'Resumo estruturado da solução';

    const cardItems: Array<[string, string]> =
      data.items && data.items.length > 0
        ? data.items
        : [
            ['1. A ideia', latestDiag.dor || '—'],
            ['2. O problema', latestDiag.ideia_lapidada || '—'],
            ['3. O principal impacto', latestDiag.quem_sofre || '—'],
            ['4. Como é atualmente', latestDiag.pontos_cegos_auditados || '—'],
            ['5. O que poderia ser feito diferente para melhorar esse processo?', latestDiag.solucao || '—'],
          ];

    matrixCards.innerHTML = '';
    for (const [label, value] of cardItems) {
      const card = document.createElement('div');
      card.className = 'p-3 rounded-xl bg-slate-900/75 border border-white/10';
      const titleEl = document.createElement('div');
      titleEl.className = 'text-[10px] uppercase tracking-wider text-emerald-300/80 mb-1';
      titleEl.textContent = label;
      const bodyEl = document.createElement('div');
      bodyEl.className = 'text-slate-100 leading-snug';
      bodyEl.textContent = value;
      card.append(titleEl, bodyEl);
      matrixCards.appendChild(card);
    }

    latestMatrixText = (data.resposta || '').trim();

    toggleMatrixBtn.classList.remove('hidden');
    matrixPanel.classList.remove('hidden');
    liveArtifacts.classList.add('hidden');
    diagPanel.classList.add('hidden');
    debugHud.classList.add('hidden');
    renderer.setLayoutSide?.('left');
    pendingFinalWave = true;
    finalWaveSawSpeaking =
      effectiveState === 'speaking' ||
      serverState === 'thinking' ||
      audioEngine.isPlaying ||
      isSimulatingSpeech;
    pendingFinalWaveAt = performance.now();
    showToast('Matriz de Validação pronta!');
  };

  const client = new TotemClient({
    onState: (state, ttfaMs) => {
      serverState = state;
      audioEngine.setTotemState(state);
      const isSpeaking = audioEngine.isPlaying || isSimulatingSpeech;
      const nextVisual: TotemState = isSpeaking ? 'speaking' : state;
      applyVisualState(nextVisual, ttfaMs ?? null);
    },
    onAudioOut: (msg) => {
      if (msg.text) {
        const shouldAppend = audioEngine.isPlaying || effectiveState === 'speaking';
        showKineticText(msg.text, shouldAppend);
      }
      void audioEngine.enqueueBase64Audio(msg.data, msg.format);
    },
    onSpeakText: (text, rate) => {
      showKineticText(text);
      speakWithBrowserTts(text, rate);
    },
    onInterrupt: () => {
      audioEngine.clearPlaybackBuffer();
      clearStandaloneSpeech();
      clearKineticText();
      applyVisualState(serverState);
    },
    onMetrics: (metrics) => {
      if (typeof metrics.ttfa_ms === 'number') {
        ttfaBadge.textContent = `TTFA: ${Math.round(metrics.ttfa_ms)} ms`;
        ttfaBadge.classList.remove('hidden');
      }
    },
    onTranscript: (text, wakeMatched) => {
      if (wakeMatched === false) {
        updateSttDebug(text, `Aguardando "${config.voice.wake_word_phrase}"`);
        showToast(`Ouvi "${text}" (aguardando "${config.voice.wake_word_phrase}")`);
      } else {
        updateSttDebug(text, 'Enviado para IA');
        showToast(`Você: "${text}"`);
      }
    },
    onDiag: (data) => {
      jsonDebugContent.textContent = JSON.stringify(data, null, 2);
      renderDiag(data);
    },
    onMatrix: (data) => {
      renderMatrix(data);
    },
    onConnectionChange: (connected) => {
      if (connected) {
        wsStatusText.textContent = `Conectado (${config.voice.pipeline_mode})`;
        wsStatusText.className = 'mt-1 text-[11px] text-emerald-400 font-mono';
      } else {
        wsStatusText.textContent = 'Backend offline — operando em Modo Standalone.';
        wsStatusText.className = 'mt-1 text-[11px] text-amber-400 font-mono';
        serverState = 'idle';
        if (!audioEngine.isPlaying && !isSimulatingSpeech) {
          applyVisualState('idle');
        }
      }
    },
    onError: (message) => {
      showToast(message);
    },
  });

  let sessionActive = !config.voice.wake_word_enabled;
  let pendingSessionEnd = false;
  let goodbyeSawThinkingOrSpeaking = false;
  let pendingFinalWave = false;
  let finalWaveSawSpeaking = false;
  let pendingFinalWaveAt = 0;
  let sessionEndFallbackTimer: number | null = null;
  let goodbyeCountdownTimer: number | null = null;

  const clearGoodbyeCountdown = (): void => {
    if (goodbyeCountdownTimer !== null) {
      window.clearInterval(goodbyeCountdownTimer);
      goodbyeCountdownTimer = null;
    }
    goodbyeTimerContainer.classList.add('hidden');
    goodbyeTimerFill.style.width = '100%';
  };

  const startGoodbyeCountdown = (durationMs = 10000): void => {
    clearGoodbyeCountdown();
    const startedAt = Date.now();
    goodbyeTimerContainer.classList.remove('hidden');
    goodbyeTimerLabel.textContent = `Encerrando em ${Math.ceil(durationMs / 1000)}s`;
    goodbyeTimerFill.style.width = '100%';

    goodbyeCountdownTimer = window.setInterval(() => {
      const elapsed = Date.now() - startedAt;
      const remainingMs = Math.max(0, durationMs - elapsed);
      const pct = (remainingMs / durationMs) * 100;
      goodbyeTimerFill.style.width = `${pct.toFixed(1)}%`;
      goodbyeTimerLabel.textContent = `Encerrando em ${Math.ceil(remainingMs / 1000)}s`;

      if (remainingMs <= 0) {
        clearGoodbyeCountdown();
        if (audioEngine.isMicActive) {
          void audioEngine.toggleMic();
        }
        endVoiceSession();
      }
    }, 100);
  };
  let wakePromptTimer: number | null = null;
  let wakePromptSuppressedUntil = 0;

  const PERSONA_STORAGE_KEY = 'totem_selected_persona';
  const storedPersona = window.localStorage.getItem(PERSONA_STORAGE_KEY) as PersonaId | null;
  let selectedPersonaId: PersonaId = PERSONAS.some((p) => p.id === storedPersona)
    ? (storedPersona as PersonaId)
    : DEFAULT_PERSONA_ID;
  let focusedPersonaId: PersonaId = selectedPersonaId;

  const getSelectedPersona = (): PersonaOption =>
    PERSONAS.find((p) => p.id === selectedPersonaId) ?? PERSONAS[0];

  const syncWakePrompt = (): void => {
    const activePersona = getSelectedPersona();
    const hasMediaStage =
      PERSONAS_ENABLED && Boolean(activePersona.introVideoUrl || activePersona.model3dUrl);
    const shouldShow =
      config.voice.wake_word_enabled &&
      !sessionActive &&
      !hasMediaStage &&
      Date.now() >= wakePromptSuppressedUntil;
    wakePrompt.classList.toggle('hidden', !shouldShow);
    wakePrompt.style.display = shouldShow ? 'flex' : 'none';
  };

  const suppressWakePromptFor = (ms: number): void => {
    wakePromptSuppressedUntil = Date.now() + ms;
    syncWakePrompt();
    if (wakePromptTimer !== null) {
      window.clearTimeout(wakePromptTimer);
    }
    wakePromptTimer = window.setTimeout(() => {
      wakePromptTimer = null;
      syncWakePrompt();
    }, ms);
  };

  const endVoiceSession = (): void => {
    pendingSessionEnd = false;
    goodbyeSawThinkingOrSpeaking = false;
    pendingFinalWave = false;
    finalWaveSawSpeaking = false;
    if (sessionEndFallbackTimer !== null) {
      window.clearTimeout(sessionEndFallbackTimer);
      sessionEndFallbackTimer = null;
    }
    if (config.voice.wake_word_enabled) {
      sessionActive = false;
    }
    clearPendingTurn();
    client.sendReset();
    clearLiveArtifacts();
    renderDiag({ estagio: '0_chegada' });
    latestMatrixText = '';
    matrixPanel.classList.add('hidden');
    toggleMatrixBtn.classList.add('hidden');
    renderer.setLayoutSide?.('center');
    if (config.voice.wake_word_enabled) {
      serverState = 'idle';
      applyVisualState('idle');
      wakePromptSuppressedUntil = 0;
      syncWakePrompt();
      showToast(`Sessão encerrada. Diga "${config.voice.wake_word_phrase}" para iniciar.`);
    }
  };

  let lastTranscriptAt = 0;
  let hadUntranscribedVoice = false;

  const clearPendingTurn = (): void => {
    pendingTranscript = '';
    lastTranscriptAt = 0;
    hadUntranscribedVoice = false;
    if (turnCommitTimer !== null) {
      window.clearTimeout(turnCommitTimer);
      turnCommitTimer = null;
    }
  };

  const commitPendingTurn = (): void => {
    const raw = pendingTranscript.trim();
    clearPendingTurn();
    if (!raw) return;

    const cleanedInput = stripTrailingFillers(raw) || raw;
    if (config.voice.wake_word_enabled && !sessionActive) {
      const { matched, cleaned } = matchWakeWord(cleanedInput, config.voice.wake_word_phrase);
      if (!matched) {
        showToast(`Em espera — diga "${config.voice.wake_word_phrase}" para iniciar.`);
        return;
      }
      sessionActive = true;
      pendingSessionEnd = false;
      goodbyeSawThinkingOrSpeaking = false;
      syncWakePrompt();
      serverState = 'listening';
      applyVisualState('listening');
      showToast('Sessão iniciada!');
      client.sendTextInput(cleaned || 'Oi');
      return;
    }
    showToast(`Você: "${cleanedInput}"`);
    clearKineticText();
    if (isGoodbyePhrase(cleanedInput)) {
      audioEngine.clearPlaybackBuffer();
      clearStandaloneSpeech();
      suppressWakePromptFor(10000);
      renderer.triggerWave?.(10000, 'center');
      startGoodbyeCountdown(10000);
      return;
    }
    client.sendTextInput(cleanedInput);
  };

  const scheduleTurnCommit = (extraWait = false): void => {
    if (!pendingTranscript.trim()) return;
    if (turnCommitTimer !== null) {
      window.clearTimeout(turnCommitTimer);
    }
    const baseDelay = config.voice.turn_debounce_ms ?? 900;
    const hesitationDelay = config.voice.turn_hesitation_ms ?? 2400;
    const delayMs = extraWait || isHesitationOrIncomplete(pendingTranscript)
      ? Math.max(baseDelay, hesitationDelay)
      : baseDelay;

    turnCommitTimer = window.setTimeout(() => {
      turnCommitTimer = null;
      commitPendingTurn();
    }, delayMs);
  };

  const audioEngine = new AudioEngine(config.voice, {
    onAudioChunk: (base64Pcm16) => {
      client.sendAudioChunk(base64Pcm16);
    },
    onAudioEnd: () => {
      client.sendAudioEnd();
    },
    onSpeechActivity: () => {
      if (pendingTranscript.trim()) {
        if (lastTranscriptAt > 0 && Date.now() - lastTranscriptAt > 250) {
          hadUntranscribedVoice = true;
        }
        scheduleTurnCommit(hadUntranscribedVoice);
      }
    },
    onTranscript: (text) => {
      const chunk = text.trim();
      if (!chunk) return;
      hideChoiceCards();
      pendingTranscript = pendingTranscript ? `${pendingTranscript} ${chunk}` : chunk;
      updateSttDebug(pendingTranscript, 'Ouvindo...');
      lastTranscriptAt = Date.now();
      hadUntranscribedVoice = false;
      const incomplete = isHesitationOrIncomplete(pendingTranscript);
      if (incomplete) {
        showToast('Ouvindo... pode continuar');
      }
      scheduleTurnCommit(incomplete);
    },
    onBargeIn: () => {
      clearStandaloneSpeech();
      clearKineticText();
      client.sendInterrupt();
      serverState = 'listening';
      audioEngine.setTotemState('listening');
      applyVisualState('listening');
      showToast('Interrompido pela sua voz (Barge-in)');
    },
    onMicStateChange: (active) => {
      syncMicButtons(active);
      if (active) {
        if (config.voice.wake_word_enabled && !sessionActive) {
          serverState = 'idle';
          applyVisualState('idle');
          showToast(`Em espera. Diga "${config.voice.wake_word_phrase}" para iniciar.`);
        } else {
          serverState = 'listening';
          applyVisualState('listening');
          showToast('Microfone ativado com cancelamento de eco (AEC).');
        }
      } else {
        clearPendingTurn();
        if (effectiveState === 'listening') {
          serverState = 'idle';
          applyVisualState('idle');
        }
        showToast('Microfone desativado.');
      }
      client.sendStateHint(active ? 'listening' : 'idle');
    },
    onError: (message) => {
      showToast(message);
    },
  });

  const triggerBargeIn = (reason = 'Fala interrompida (Barge-in)'): void => {
    audioEngine.clearPlaybackBuffer();
    clearStandaloneSpeech();
    clearKineticText();
    client.sendInterrupt();
    const fallbackState: TotemState = audioEngine.isMicActive ? 'listening' : 'idle';
    serverState = fallbackState;
    applyVisualState(fallbackState);
    showToast(reason);
  };

  const simulateBotResponse = async (): Promise<void> => {
    await audioEngine.unlock();
    audioEngine.clearPlaybackBuffer();
    clearStandaloneSpeech();

    const phrase = SAMPLE_PHRASES[Math.floor(Math.random() * SAMPLE_PHRASES.length)];

    if (client.isConnected) {
      client.sendTextInput(phrase);
      return;
    }

    const startTime = performance.now();
    applyVisualState('thinking');
    speechTimer = window.setTimeout(() => {
      const ttfa = performance.now() - startTime;
      applyVisualState('speaking', ttfa);
      isSimulatingSpeech = true;

      const synth = window.speechSynthesis;
      if (synth) {
        const utterance = new SpeechSynthesisUtterance(phrase);
        utterance.lang = 'pt-BR';
        utterance.rate = config.voice.tts_rate || 1.08;
        utterance.onend = () => {
          isSimulatingSpeech = false;
          applyVisualState(audioEngine.isMicActive ? 'listening' : 'idle');
        };
        utterance.onerror = () => {
          isSimulatingSpeech = false;
          applyVisualState(audioEngine.isMicActive ? 'listening' : 'idle');
        };
        synth.speak(utterance);
      } else {
        speechTimer = window.setTimeout(() => {
          isSimulatingSpeech = false;
          applyVisualState(audioEngine.isMicActive ? 'listening' : 'idle');
        }, 3200);
      }
    }, 360);
  };

  for (const btn of stateButtons) {
    btn.addEventListener('click', () => {
      audioEngine.clearPlaybackBuffer();
      clearStandaloneSpeech();
      const target = (btn.dataset.state as TotemState) || 'idle';
      serverState = target;
      applyVisualState(target);
    });
  }

  const handleMicToggle = (): void => {
    void audioEngine.toggleMic();
  };
  micBtn.addEventListener('click', handleMicToggle);
  quickMicBtn.addEventListener('click', handleMicToggle);

  const handleTestVoice = (): void => {
    void simulateBotResponse();
  };
  simulateSpeechBtn.addEventListener('click', handleTestVoice);
  quickTestBtn.addEventListener('click', handleTestVoice);

  const handleBargeIn = (): void => {
    triggerBargeIn();
  };
  bargeInBtn.addEventListener('click', handleBargeIn);
  quickStopBtn.addEventListener('click', handleBargeIn);

  inputCount.addEventListener('input', () => {
    const val = parseInt(inputCount.value, 10);
    config.ui.particles.count = val;
    valCount.textContent = String(val);
    renderer.updateConfig(config.ui);
  });

  inputReactivity.addEventListener('input', () => {
    const val = parseFloat(inputReactivity.value);
    config.ui.particles.voice_reactivity = val;
    valReactivity.textContent = val.toFixed(1);
    renderer.updateConfig(config.ui);
  });

  inputSpeed.addEventListener('input', () => {
    const val = parseFloat(inputSpeed.value);
    config.ui.particles.base_speed = val;
    valSpeed.textContent = val.toFixed(1);
    renderer.updateConfig(config.ui);
  });

  inputLink.addEventListener('input', () => {
    const val = parseInt(inputLink.value, 10);
    config.ui.particles.link_distance = val;
    valLink.textContent = String(val);
    renderer.updateConfig(config.ui);
  });

  wsConnectBtn.addEventListener('click', () => {
    const url = wsUrlInput.value.trim();
    if (url) {
      wsStatusText.textContent = 'Conectando ao backend...';
      wsStatusText.className = 'mt-1 text-[11px] text-slate-400 font-mono';
      client.connect(url);
    }
  });

  const toggleHud = (): void => {
    debugHud.classList.toggle('hidden');
  };

  toggleHudBtn.addEventListener('click', toggleHud);
  closeHudBtn.addEventListener('click', () => {
    debugHud.classList.add('hidden');
  });

  const loadAiInfo = async (): Promise<void> => {
    try {
      const res = await fetch('/api/ai-info');
      if (!res.ok) return;
      const info = (await res.json()) as {
        pipeline_mode: string;
        stt: { provider: string; hosting: string; detail: string };
        llm: { provider: string; hosting: string; detail: string; endpoint?: string };
        tts: { provider: string; hosting: string; detail: string };
        turn_taking: {
          vad_engine: string;
          vad_silence_ms: number;
          turn_debounce_ms: number;
          turn_hesitation_ms: number;
          barge_in_enabled: boolean;
          filler_enabled: boolean;
          tts_rate: number;
        };
      };
      aiInfoPipelineBadge.textContent = info.pipeline_mode;
      aiInfoContent.innerHTML = '';

      const cards: Array<[string, string, string, string?]> = [
        ['STT (Escuta / Voz → Texto)', info.stt.provider, info.stt.hosting, info.stt.detail],
        ['LLM (Cérebro / Diálogo)', info.llm.provider, info.llm.hosting, `${info.llm.detail}${info.llm.endpoint ? ` · ${info.llm.endpoint}` : ''}`],
        ['TTS (Voz / Texto → Áudio)', info.tts.provider, info.tts.hosting, info.tts.detail],
        [
          'Turn-taking & Áudio',
          `VAD ${info.turn_taking.vad_engine}`,
          `Debounce ${info.turn_taking.turn_debounce_ms} ms / Hesitação ${info.turn_taking.turn_hesitation_ms} ms`,
          `Silêncio VAD: ${info.turn_taking.vad_silence_ms} ms · Barge-in: ${info.turn_taking.barge_in_enabled ? 'Sim' : 'Não'} · Filler: ${info.turn_taking.filler_enabled ? 'Sim' : 'Não'} · Velocidade TTS: ${info.turn_taking.tts_rate}`,
        ],
      ];

      for (const [title, provider, hosting, detail] of cards) {
        const card = document.createElement('div');
        card.className = 'p-2.5 rounded-xl bg-slate-900/75 border border-white/10 space-y-1';
        const top = document.createElement('div');
        top.className = 'flex items-center justify-between gap-2';
        const titleEl = document.createElement('span');
        titleEl.className = 'text-[10px] uppercase tracking-wider text-sky-300 font-semibold';
        titleEl.textContent = title;
        const provEl = document.createElement('span');
        provEl.className = 'text-[10px] font-mono px-1.5 py-0.5 rounded bg-white/10 text-slate-200';
        provEl.textContent = provider;
        top.append(titleEl, provEl);

        const hostEl = document.createElement('div');
        hostEl.className = 'text-slate-100 font-medium';
        hostEl.textContent = hosting;

        card.append(top, hostEl);
        if (detail) {
          const detEl = document.createElement('div');
          detEl.className = 'text-[11px] font-mono text-slate-400 break-words';
          detEl.textContent = detail;
          card.appendChild(detEl);
        }
        aiInfoContent.appendChild(card);
      }
    } catch {
      aiInfoContent.innerHTML = '<p class="text-rose-300">Não foi possível carregar /api/ai-info.</p>';
    }
  };

  const TTS_PROVIDERS: TtsProviderChoice[] = ['elevenlabs', 'piper', 'kokoro', 'qwen3_tts', 'mms_tts', 'tiny_voca'];
  const TTS_LABELS: Record<TtsProviderChoice, string> = {
    elevenlabs: 'Voz: ElevenLabs',
    piper: 'Voz: Piper',
    kokoro: 'Voz: Kokoro',
    qwen3_tts: 'Voz: Qwen3',
    mms_tts: 'Voz: MMS',
    tiny_voca: 'Voz: TinyVoca',
  };
  const TTS_STYLES: Record<TtsProviderChoice, string> = {
    elevenlabs:
      'h-12 sm:h-11 px-3.5 rounded-full flex items-center justify-center gap-1.5 text-xs font-medium bg-amber-500/20 hover:bg-amber-500/30 active:scale-95 text-amber-200 border border-amber-400/35 transition-all',
    piper:
      'h-12 sm:h-11 px-3.5 rounded-full flex items-center justify-center gap-1.5 text-xs font-medium bg-emerald-500/20 hover:bg-emerald-500/30 active:scale-95 text-emerald-200 border border-emerald-400/35 transition-all',
    kokoro:
      'h-12 sm:h-11 px-3.5 rounded-full flex items-center justify-center gap-1.5 text-xs font-medium bg-fuchsia-500/20 hover:bg-fuchsia-500/30 active:scale-95 text-fuchsia-200 border border-fuchsia-400/35 transition-all',
    qwen3_tts:
      'h-12 sm:h-11 px-3.5 rounded-full flex items-center justify-center gap-1.5 text-xs font-medium bg-sky-500/20 hover:bg-sky-500/30 active:scale-95 text-sky-200 border border-sky-400/35 transition-all',
    mms_tts:
      'h-12 sm:h-11 px-3.5 rounded-full flex items-center justify-center gap-1.5 text-xs font-medium bg-violet-500/20 hover:bg-violet-500/30 active:scale-95 text-violet-200 border border-violet-400/35 transition-all',
    tiny_voca:
      'h-12 sm:h-11 px-3.5 rounded-full flex items-center justify-center gap-1.5 text-xs font-medium bg-teal-500/20 hover:bg-teal-500/30 active:scale-95 text-teal-200 border border-teal-400/35 transition-all',
  };

  let currentTtsProvider: TtsProviderChoice = TTS_PROVIDERS.includes(
    config.voice.tts_provider as TtsProviderChoice
  )
    ? (config.voice.tts_provider as TtsProviderChoice)
    : 'elevenlabs';

  const syncTtsButton = (): void => {
    toggleTtsLabel.textContent = TTS_LABELS[currentTtsProvider];
    toggleTtsBtn.className = TTS_STYLES[currentTtsProvider];
  };
  syncTtsButton();

  toggleTtsBtn.addEventListener('click', () => {
    const nextIdx = (TTS_PROVIDERS.indexOf(currentTtsProvider) + 1) % TTS_PROVIDERS.length;
    const next = TTS_PROVIDERS[nextIdx];
    currentTtsProvider = next;
    config.voice.tts_provider = next;
    syncTtsButton();
    client.sendTtsProvider(next);
    void fetch('/api/tts-provider', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: next }),
    }).then(() => {
      if (!aiInfoPanel.classList.contains('hidden')) {
        void loadAiInfo();
      }
    });
    showToast(`${TTS_LABELS[next]} ativada.`);
  });

  const syncPersonaVideoMuteButton = (): void => {
    personaVideoMuteBtn.textContent = personaIntroVideo.muted ? 'Ativar som' : 'Silenciar';
  };

  const syncPreviewMuteButton = (): void => {
    personaPreviewMuteBtn.textContent = personaPreviewVideo.muted ? 'Ativar som' : 'Silenciar';
  };

  const renderPersonaShowcase = (personaId: PersonaId): void => {
    const persona = PERSONAS.find((p) => p.id === personaId) ?? PERSONAS[0];
    personaSpotlight.style.background = `radial-gradient(circle, ${persona.glowHex} 0%, transparent 70%)`;
    personaHeroName.textContent = persona.name;
    personaHeroDesc.textContent = persona.description;

    const isAlreadyActive = persona.id === selectedPersonaId;
    personaConfirmBtn.textContent = isAlreadyActive
      ? `Selecionada: ${persona.name} (Enter)`
      : `Confirmar ${persona.name}`;

    const isInovacao = persona.id === 'inovacao';
    personaSelectOverlay.classList.toggle('bg-slate-950/40', isInovacao);
    personaSelectOverlay.classList.toggle('bg-slate-950/80', !isInovacao);

    if (isInovacao) {
      personaPreviewParticles.classList.remove('hidden');
      personaPreviewVideoWrap.classList.add('hidden');
      personaPreviewModelWrap.classList.add('hidden');
      personaPreviewCard.classList.add('hidden');
      personaPreviewVideo.pause();
    } else if (persona.introVideoUrl) {
      personaPreviewParticles.classList.add('hidden');
      personaPreviewModelWrap.classList.add('hidden');
      personaPreviewCard.classList.add('hidden');
      personaPreviewVideoWrap.classList.remove('hidden');
      if (personaPreviewVideo.getAttribute('src') !== persona.introVideoUrl) {
        personaPreviewVideo.setAttribute('src', persona.introVideoUrl);
      }
      const rotDeg = persona.videoRotationDeg ?? 0;
      personaPreviewVideo.style.transform = `translate(-50%, -50%) rotate(${rotDeg}deg)`;
      syncPreviewMuteButton();
      void personaPreviewVideo.play().catch(() => {});
    } else if (persona.model3dUrl) {
      personaPreviewParticles.classList.add('hidden');
      personaPreviewVideoWrap.classList.add('hidden');
      personaPreviewCard.classList.add('hidden');
      personaPreviewVideo.pause();
      personaPreviewModelWrap.classList.remove('hidden');
      if (personaPreviewModel.getAttribute('src') !== persona.model3dUrl) {
        personaPreviewModel.setAttribute('src', persona.model3dUrl);
      }
      personaPreviewModelWrap.style.boxShadow = `0 0 55px ${persona.glowHex}40`;
      personaPreviewModelWrap.style.borderColor = `${persona.glowHex}66`;
    } else {
      personaPreviewParticles.classList.add('hidden');
      personaPreviewVideoWrap.classList.add('hidden');
      personaPreviewModelWrap.classList.add('hidden');
      personaPreviewVideo.pause();
      personaPreviewCard.classList.remove('hidden');
      personaPreviewIcon.textContent = persona.icon;
      personaPreviewBadge.textContent = persona.stageBadge;
      personaPreviewCard.style.boxShadow = `0 0 45px ${persona.glowHex}33`;
      personaPreviewCard.style.borderColor = `${persona.glowHex}66`;
    }
  };

  const renderPersonaGrid = (): void => {
    personaGrid.innerHTML = '';
    for (const persona of PERSONAS) {
      const isFocused = persona.id === focusedPersonaId;
      const isSelected = persona.id === selectedPersonaId;
      const card = document.createElement('button');
      card.type = 'button';
      card.dataset.personaId = persona.id;
      card.className = isFocused
        ? `persona-tile persona-tile-focused text-left p-3 rounded-2xl bg-gradient-to-br ${persona.accentClass} border-2 ring-2 ring-white/40 shadow-2xl`
        : 'persona-tile text-left p-3 rounded-2xl bg-slate-900/75 hover:bg-slate-800/85 border border-white/10 text-slate-300 opacity-75 hover:opacity-100';

      if (isFocused) {
        card.style.boxShadow = `0 0 24px ${persona.glowHex}44`;
      }

      const topRow = document.createElement('div');
      topRow.className = 'flex items-center justify-between gap-1.5 mb-2';
      const iconEl = document.createElement('span');
      iconEl.className = 'text-2xl leading-none';
      iconEl.textContent = persona.icon;
      const badgeEl = document.createElement('span');
      badgeEl.className = isSelected
        ? 'text-[10px] font-semibold px-2 py-0.5 rounded-full bg-emerald-500/30 text-emerald-200 border border-emerald-400/40'
        : 'text-[10px] font-mono px-1.5 py-0.5 rounded-full bg-white/5 text-slate-400';
      badgeEl.textContent = isSelected ? 'Ativa' : persona.badgeText;
      topRow.append(iconEl, badgeEl);

      const nameEl = document.createElement('div');
      nameEl.className = 'text-sm font-bold text-white truncate';
      nameEl.textContent = persona.name;

      const tagEl = document.createElement('div');
      tagEl.className = 'text-[11px] text-slate-300/85 truncate';
      tagEl.textContent = persona.tagline;

      card.append(topRow, nameEl, tagEl);
      card.addEventListener('click', () => {
        if (focusedPersonaId === persona.id) {
          applyPersona(persona.id, true);
          closePersonaSelect();
        } else {
          focusPersona(persona.id);
        }
      });
      personaGrid.appendChild(card);
    }

    const focusedEl = personaGrid.querySelector<HTMLElement>(
      `[data-persona-id="${focusedPersonaId}"]`
    );
    focusedEl?.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  };

  const focusPersona = (personaId: PersonaId): void => {
    focusedPersonaId = personaId;
    renderPersonaShowcase(personaId);
    renderPersonaGrid();
  };

  const stepPersonaFocus = (delta: number): void => {
    const idx = PERSONAS.findIndex((p) => p.id === focusedPersonaId);
    const baseIdx = idx >= 0 ? idx : 0;
    const nextIdx = (baseIdx + delta + PERSONAS.length) % PERSONAS.length;
    focusPersona(PERSONAS[nextIdx].id);
  };

  function closePersonaSelect(): void {
    personaSelectOverlay.classList.add('hidden');
    personaSelectOverlay.classList.remove('flex');
    personaPreviewVideo.pause();
    const activePersona = getSelectedPersona();
    if (activePersona.introVideoUrl && !personaVideoStage.classList.contains('hidden')) {
      void personaIntroVideo.play().catch(() => {});
    }
    if (activePersona.model3dUrl) {
      personaModelStage.classList.remove('hidden');
    }
  }

  function openPersonaSelect(): void {
    if (!PERSONAS_ENABLED) return;
    diagPanel.classList.add('hidden');
    aiInfoPanel.classList.add('hidden');
    matrixPanel.classList.add('hidden');
    if (isMobile) debugHud.classList.add('hidden');
    personaIntroVideo.pause();
    personaModelStage.classList.add('hidden');
    focusedPersonaId = selectedPersonaId;
    personaSelectOverlay.classList.remove('hidden');
    personaSelectOverlay.classList.add('flex');
    renderPersonaShowcase(focusedPersonaId);
    renderPersonaGrid();
  }

  const applyPersona = (personaId: PersonaId, announce = false): void => {
    const persona = PERSONAS.find((p) => p.id === personaId) ?? PERSONAS[0];
    selectedPersonaId = persona.id;
    focusedPersonaId = persona.id;
    window.localStorage.setItem(PERSONA_STORAGE_KEY, persona.id);
    togglePersonasLabel.textContent = `Persona: ${persona.name}`;
    renderPersonaGrid();

    if (persona.introVideoUrl) {
      personaModelStage.classList.add('hidden');
      if (personaIntroVideo.getAttribute('src') !== persona.introVideoUrl) {
        personaIntroVideo.setAttribute('src', persona.introVideoUrl);
      }
      const rotDeg = persona.videoRotationDeg ?? 0;
      personaIntroVideo.style.transform = `translate(-50%, -50%) rotate(${rotDeg}deg)`;
      personaVideoLabel.textContent = `${persona.name} • Apresentação`;
      syncPersonaVideoMuteButton();
      personaVideoStage.classList.remove('hidden');
      if (personaSelectOverlay.classList.contains('hidden')) {
        void personaIntroVideo.play().catch(() => {});
      }
    } else if (persona.model3dUrl) {
      personaIntroVideo.pause();
      personaVideoStage.classList.add('hidden');
      if (personaStageModel.getAttribute('src') !== persona.model3dUrl) {
        personaStageModel.setAttribute('src', persona.model3dUrl);
      }
      personaModelLabel.textContent = `${persona.name} • Avatar 3D`;
      if (personaSelectOverlay.classList.contains('hidden')) {
        personaModelStage.classList.remove('hidden');
      }
    } else {
      personaIntroVideo.pause();
      personaVideoStage.classList.add('hidden');
      personaModelStage.classList.add('hidden');
    }

    syncWakePrompt();
    if (announce) {
      showToast(`Persona ${persona.name} selecionada.`);
    }
  };

  togglePersonasBtn.addEventListener('click', () => {
    if (personaSelectOverlay.classList.contains('hidden')) {
      openPersonaSelect();
    } else {
      closePersonaSelect();
    }
  });
  closePersonaBtn.addEventListener('click', () => {
    closePersonaSelect();
  });
  personaConfirmBtn.addEventListener('click', () => {
    applyPersona(focusedPersonaId, true);
    closePersonaSelect();
  });
  personaPrevBtn.addEventListener('click', () => {
    stepPersonaFocus(-1);
  });
  personaNextBtn.addEventListener('click', () => {
    stepPersonaFocus(1);
  });
  personaPreviewMuteBtn.addEventListener('click', () => {
    personaPreviewVideo.muted = !personaPreviewVideo.muted;
    syncPreviewMuteButton();
    if (!personaPreviewVideo.muted) {
      void personaPreviewVideo.play().catch(() => {});
    }
  });
  personaVideoChangeBtn.addEventListener('click', () => {
    openPersonaSelect();
  });
  personaModelChangeBtn.addEventListener('click', () => {
    openPersonaSelect();
  });
  personaVideoMuteBtn.addEventListener('click', () => {
    personaIntroVideo.muted = !personaIntroVideo.muted;
    syncPersonaVideoMuteButton();
    if (!personaIntroVideo.muted) {
      void personaIntroVideo.play().catch(() => {});
    }
  });

  toggleDiagBtn.addEventListener('click', () => {
    const willShow = diagPanel.classList.contains('hidden');
    diagPanel.classList.toggle('hidden');
    if (willShow) {
      matrixPanel.classList.add('hidden');
      aiInfoPanel.classList.add('hidden');
      closePersonaSelect();
      if (isMobile) debugHud.classList.add('hidden');
    }
  });
  closeDiagBtn.addEventListener('click', () => {
    diagPanel.classList.add('hidden');
  });

  toggleAiInfoBtn.addEventListener('click', () => {
    const willShow = aiInfoPanel.classList.contains('hidden');
    aiInfoPanel.classList.toggle('hidden');
    if (willShow) {
      diagPanel.classList.add('hidden');
      matrixPanel.classList.add('hidden');
      closePersonaSelect();
      if (isMobile) debugHud.classList.add('hidden');
      void loadAiInfo();
    }
  });
  closeAiInfoBtn.addEventListener('click', () => {
    aiInfoPanel.classList.add('hidden');
  });
  aiInfoRefreshBtn.addEventListener('click', () => {
    void loadAiInfo();
  });
  diagResetBtn.addEventListener('click', () => {
    clearPendingTurn();
    audioEngine.clearPlaybackBuffer();
    clearStandaloneSpeech();
    client.sendReset();
    clearLiveArtifacts();
    renderDiag({ estagio: '0_chegada' });
    latestMatrixText = '';
    matrixPanel.classList.add('hidden');
    toggleMatrixBtn.classList.add('hidden');
    renderer.setLayoutSide?.('center');
    showToast('Nova conversa iniciada.');
  });

  toggleMatrixBtn.addEventListener('click', () => {
    const willShow = matrixPanel.classList.contains('hidden');
    matrixPanel.classList.toggle('hidden');
    renderer.setLayoutSide?.(willShow ? 'left' : 'center');
    if (willShow) {
      diagPanel.classList.add('hidden');
      closePersonaSelect();
      debugHud.classList.add('hidden');
    }
  });
  closeMatrixBtn.addEventListener('click', () => {
    pendingFinalWave = false;
    finalWaveSawSpeaking = false;
    matrixPanel.classList.add('hidden');
    renderer.setLayoutSide?.('center');
  });
  matrixCopyBtn.addEventListener('click', () => {
    const toCopy = latestMatrixText;
    if (!toCopy) return;
    void navigator.clipboard
      ?.writeText(toCopy)
      .then(() => showToast('Matriz copiada!'))
      .catch(() => showToast('Não foi possível copiar automaticamente.'));
  });

  hideHudBtn.addEventListener('click', () => {
    setHudHidden(true);
  });
  restoreHudBtn.addEventListener('click', () => {
    setHudHidden(false);
  });

  const DEV_STAGES = [
    '0_chegada',
    '1_entender',
    '2_lapidar',
    '3_mvp',
    '4_cartao_final',
    '5_encerramento',
  ] as const;

  const dismissIntroPresentation = (): void => {
    personaIntroVideo.pause();
    personaVideoStage.classList.add('hidden');
    personaSelectOverlay.classList.add('hidden');
    personaSelectOverlay.classList.remove('flex');
  };

  const skipToStage = (targetStage: string): void => {
    dismissIntroPresentation();
    suppressWakePromptFor(60 * 60 * 1000);
    const mockDiag: DiagData = {
      estagio: targetStage,
      nome_usuario: latestDiag.nome_usuario || 'Caio (Teste)',
      setor_usuario: latestDiag.setor_usuario || 'Inovação',
      dor: latestDiag.dor || 'Automatizar a triagem de ideias no totem',
      ideia_lapidada: latestDiag.ideia_lapidada || 'Processo manual demora para consolidar as sugestões',
      quem_sofre: latestDiag.quem_sofre || 'Equipe de inovação e colaboradores',
      pontos_cegos_auditados: latestDiag.pontos_cegos_auditados || 'Registro feito em planilhas separadas',
      solucao: latestDiag.solucao || 'Painel único com resumo automático gerado pela IA',
      ideia_confirmada: true,
      mvp_definido: targetStage === '3_mvp' || targetStage === '4_cartao_final' || targetStage === '5_encerramento',
      foco: `Etapa simulada: ${targetStage}`,
    };
    renderDiag(mockDiag);
    if (targetStage === '4_cartao_final') {
      renderMatrix({
        nome_usuario: mockDiag.nome_usuario,
        setor_usuario: mockDiag.setor_usuario,
        resposta: [
          `1. A ideia: ${mockDiag.dor}`,
          `2. O problema: ${mockDiag.ideia_lapidada}`,
          `3. O principal impacto: ${mockDiag.quem_sofre}`,
          `4. Como é atualmente: ${mockDiag.pontos_cegos_auditados}`,
          `5. O que poderia ser feito diferente: ${mockDiag.solucao}`,
        ].join('\n'),
      });
    } else if (targetStage !== '5_encerramento') {
      matrixPanel.classList.add('hidden');
      renderer.setLayoutSide?.('center');
    }
    showToast(`Etapa: ${targetStage}`);
  };

  const skipNextStage = (): void => {
    const current = latestDiag.estagio || '0_chegada';
    const idx = DEV_STAGES.indexOf(current as (typeof DEV_STAGES)[number]);
    const nextStage = DEV_STAGES[idx >= 0 && idx < DEV_STAGES.length - 1 ? idx + 1 : 0];
    skipToStage(nextStage);
  };

  skipNextStageBtn.addEventListener('click', () => {
    skipNextStage();
  });
  skipFinalBtn.addEventListener('click', () => {
    skipToStage('4_cartao_final');
  });

  debugTextForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = debugTextInput.value.trim();
    if (!text) return;
    debugTextInput.value = '';
    dismissIntroPresentation();
    sessionActive = true;
    pendingSessionEnd = false;
    goodbyeSawThinkingOrSpeaking = false;
    syncWakePrompt();
    hideChoiceCards();
    audioEngine.clearPlaybackBuffer();
    clearStandaloneSpeech();
    clearKineticText();
    updateSttDebug(text, 'Texto (Debug)');
    showToast(`Você: "${text}"`);
    client.sendTextInput(text);
  });

  window.addEventListener('keydown', (e) => {
    const activeTag = document.activeElement?.tagName;
    if (activeTag === 'INPUT' || activeTag === 'TEXTAREA') return;

    if (!personaSelectOverlay.classList.contains('hidden')) {
      const keyLower = e.key.toLowerCase();
      if (e.key === 'ArrowRight' || keyLower === 'd') {
        e.preventDefault();
        stepPersonaFocus(1);
      } else if (e.key === 'ArrowLeft' || keyLower === 'a') {
        e.preventDefault();
        stepPersonaFocus(-1);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        applyPersona(focusedPersonaId, true);
        closePersonaSelect();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        closePersonaSelect();
      }
      return;
    }

    const key = e.key.toLowerCase();
    if (key === 'h') {
      toggleHud();
    } else if (key === 'f') {
      setHudHidden(!isHudHidden);
    } else if (key === 'n') {
      skipNextStage();
    } else if (key === 'p') {
      skipToStage('4_cartao_final');
    }
  });

  const handleUserUnlock = (): void => {
    void audioEngine.unlock();
    window.removeEventListener('pointerdown', handleUserUnlock);
    window.removeEventListener('keydown', handleUserUnlock);
  };
  window.addEventListener('pointerdown', handleUserUnlock);
  window.addEventListener('keydown', handleUserUnlock);

  const handleResize = (): void => {
    const w = window.visualViewport?.width ?? window.innerWidth;
    const h = window.visualViewport?.height ?? window.innerHeight;
    renderer.resize(w, h);
  };
  window.addEventListener('resize', handleResize);
  window.visualViewport?.addEventListener('resize', handleResize);

  let lastFpsTime = performance.now();
  let frameCount = 0;

  const animate = (now: number): void => {
    frameCount++;
    if (now - lastFpsTime >= 1000) {
      fpsCounter.textContent = String(frameCount);
      frameCount = 0;
      lastFpsTime = now;
    }

    const sample = audioEngine.sampleLevel();
    let simEnergy = 0;
    if (isSimulatingSpeech) {
      const syllable = Math.sin(now * 0.018) * 0.5 + 0.5;
      const cadence = Math.sin(now * 0.0045) * 0.5 + 0.5;
      simEnergy = (syllable * 0.65 + cadence * 0.35) * 0.78;
    }

    const rawEnergy = Math.max(sample.level, simEnergy);
    smoothedEnergy += (rawEnergy - smoothedEnergy) * 0.22;
    audioEnergyVal.textContent = smoothedEnergy.toFixed(2);
    document.body.style.setProperty('--voice-energy', smoothedEnergy.toFixed(3));
    renderer.setAudioLevel(smoothedEnergy, sample.bands);

    const desiredState: TotemState =
      audioEngine.isPlaying || isSimulatingSpeech ? 'speaking' : serverState;
    if (desiredState !== effectiveState) {
      if (effectiveState === 'speaking' && desiredState !== 'speaking') {
        if (kineticClearTimer !== null) {
          window.clearTimeout(kineticClearTimer);
        }
        kineticClearTimer = window.setTimeout(() => {
          animateOutKineticText();
        }, 4500);
      }
      applyVisualState(desiredState);
    }
    if (pendingFinalWave) {
      if (desiredState === 'speaking' || serverState === 'thinking') {
        finalWaveSawSpeaking = true;
      } else if (finalWaveSawSpeaking || now - pendingFinalWaveAt > 2500) {
        pendingFinalWave = false;
        finalWaveSawSpeaking = false;
        if (!matrixPanel.classList.contains('hidden')) {
          renderer.triggerWave?.(10000, 'left');
          startGoodbyeCountdown(10000);
        }
      }
    }
    if (pendingSessionEnd) {
      if (desiredState === 'speaking' || serverState === 'thinking') {
        goodbyeSawThinkingOrSpeaking = true;
      } else if (goodbyeSawThinkingOrSpeaking) {
        endVoiceSession();
      }
    }

    animLoopId = window.requestAnimationFrame(animate);
  };

  applyVisualState('idle');
  setHudHidden(true);
  if (PERSONAS_ENABLED) {
    togglePersonasBtn.classList.remove('hidden');
    applyPersona(selectedPersonaId, false);
  } else {
    togglePersonasBtn.classList.add('hidden');
    personaSelectOverlay.classList.add('hidden');
    personaSelectOverlay.classList.remove('flex');
    personaVideoStage.classList.add('hidden');
    personaModelStage.classList.add('hidden');
    personaIntroVideo.pause();
    personaPreviewVideo.pause();
    syncWakePrompt();
  }
  animLoopId = window.requestAnimationFrame(animate);
  client.connect();

  window.addEventListener('beforeunload', () => {
    if (animLoopId !== null) {
      window.cancelAnimationFrame(animLoopId);
    }
    window.removeEventListener('resize', handleResize);
    window.visualViewport?.removeEventListener('resize', handleResize);
    clearStandaloneSpeech();
    client.disconnect();
    audioEngine.destroy();
    renderer.destroy();
  });
}

void bootstrap();
