import * as THREE from 'three';
import { StereoEffect } from 'three/addons/effects/StereoEffect.js';
import { RobotAudio } from './audio.js';
import { createSpaceEnvironment } from './space.js';
import { RobotCompanion } from './robot.js';
import { VRInteractionManager } from './vr-controls.js';
import { VoiceCommandManager } from './voice.js';
import { DialogPanel } from './dialog-panel.js';
import { AIConversationController } from './ai-controller.js';
import { CameraPassthrough } from './camera-feed.js';

const loadingOverlay = document.getElementById('loading-overlay');
const loadingText = document.getElementById('loading-text');
const hintBar = document.getElementById('hint-bar');
const vrControlsBar = document.getElementById('vr-controls-bar');

const BASE_FOV = 68;
const HYPERSPACE_DURATION = 4.2;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(BASE_FOV, window.innerWidth / window.innerHeight, 0.05, 320);
camera.position.set(0, 1.6, 0);

const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.15;
document.body.appendChild(renderer.domElement);

const stereoEffect = new StereoEffect(renderer);
stereoEffect.setEyeSeparation(0.064);
stereoEffect.setSize(window.innerWidth, window.innerHeight);

const audio = new RobotAudio();
const space = createSpaceEnvironment(scene, renderer);
const robot = new RobotCompanion(scene, audio, renderer);
robot.setExperienceRoot(space.experienceRoot);
const dialogPanel = new DialogPanel(space.experienceRoot, renderer);
const cameraFeed = new CameraPassthrough(camera);

let phase = 'menu'; // 'menu' | 'hyperspace' | 'orbit'
let appReady = false;
let contextLost = false;
let hyperspaceElapsed = 0;
let robotReady = false;
let robotRetrying = false;
let robotArrived = false;
let wasStereo = false;
let wakeLockSentinel = null;
let wakeLockPending = false;

const _robotWorldPos = new THREE.Vector3();

async function requestWakeLock() {
  if (!('wakeLock' in navigator)) return;
  if (wakeLockPending || (wakeLockSentinel && !wakeLockSentinel.released)) return;
  wakeLockPending = true;
  try {
    const sentinel = await navigator.wakeLock.request('screen');
    wakeLockSentinel = sentinel;
    sentinel.addEventListener('release', () => {
      if (wakeLockSentinel === sentinel) {
        wakeLockSentinel = null;
      }
    });
  } catch {
    // Browser may require a user gesture or low-power mode prevented wake lock
  } finally {
    wakeLockPending = false;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') {
    requestWakeLock();
  }
});

window.addEventListener(
  'pointerdown',
  () => {
    requestWakeLock();
    cameraFeed.unlockPlayback();
    if (voice.isSupported() && !voice.enabled && !voice.userDisabled) {
      voice.enable();
    }
  },
  { passive: true }
);

function setHint(text) {
  if (hintBar) hintBar.textContent = text;
}

function setControlsVisible(visible) {
  if (vrControlsBar) vrControlsBar.style.display = visible ? 'flex' : 'none';
}

function updateViewportSize() {
  const w = window.innerWidth;
  const h = Math.max(1, window.innerHeight);
  const maxDpr = interaction?.stereoMode ? 1.5 : 2;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, maxDpr));
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  stereoEffect.setSize(w, h);
  if (!interaction?.stereoMode && !renderer.xr.isPresenting) {
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, w, h);
  }
}

function startHyperspace() {
  if (phase !== 'menu' || !appReady) return;
  audio.unlock();
  requestWakeLock();

  const { pos, forward } = interaction.getPlayerPose();
  space.alignToPlayer(pos, forward);

  phase = 'hyperspace';
  hyperspaceElapsed = 0;
  interaction.setPhase('hyperspace');

  voice.setMode('commands');
  voice.pause();

  cameraFeed.fadeOut(1.38);
  space.setSpaceVisible(true);
  space.setMenuVisible(false);
  setControlsVisible(false);
  setHint('Saltando para o hiperespaço... (Aguarde a chegada à órbita)');
  audio.playHyperspace(HYPERSPACE_DURATION);
}

function returnToMenu() {
  if (phase === 'menu') return;
  phase = 'menu';
  hyperspaceElapsed = 0;
  robotArrived = false;

  ai.reset();
  audio.stopHyperspace();
  audio.setAmbientOrbit(false);
  audio.playChirp('click');
  robot.reset();
  dialogPanel.hide();

  const { pos, forward } = interaction.getPlayerPose();
  space.resetToMenu(pos, forward);
  cameraFeed.fadeIn(0.45);
  if (cameraFeed.hasError) {
    space.setSpaceVisible(true);
  }
  interaction.setPhase('menu');

  voice.setMode('commands');
  voice.resume();

  if (!renderer.xr.isPresenting) {
    setControlsVisible(!interaction.stereoMode);
    if (!interaction.stereoMode) {
      camera.fov = BASE_FOV;
      camera.updateProjectionMatrix();
    }
  }

  setHint('Olhe para COMEÇAR ou diga "Começar" para iniciar');
}

const voice = new VoiceCommandManager({
  onCommand: (cmd) => {
    if (cmd === 'start') {
      startHyperspace();
    } else if (cmd === 'stop') {
      returnToMenu();
    } else if (cmd === 'recenter') {
      interaction.recenter();
    }
  },
  onInterim: (text) => {
    if (phase !== 'orbit' || !dialogPanel.group.visible || ai.inFlight) return;
    if (text) {
      dialogPanel.setInterimUser(text);
      robot.setMood('listening');
    } else {
      dialogPanel.clearInterimUser();
    }
  },
  onTranscript: (text) => {
    if (phase !== 'orbit' || !dialogPanel.group.visible) return;
    ai.sendMessage(text);
  },
  onStateChange: (state) => {
    if (phase !== 'orbit' || !dialogPanel.group.visible) return;
    if (state === 'listening') {
      if (!ai.inFlight) {
        const isConv = voice.mode === 'conversation';
        dialogPanel.setStatus(isConv ? 'OUVINDO...' : '', true);
        if (isConv) robot.setMood('listening');
      } else {
        dialogPanel.setStatus(undefined, true);
      }
    } else if (state === 'paused') {
      dialogPanel.setStatus(ai.inFlight ? undefined : '', false);
    } else if (state === 'off') {
      dialogPanel.setStatus(ai.inFlight ? undefined : '', false);
      if (!ai.inFlight && robot.mood === 'listening') {
        robot.setMood('idle');
      }
    } else if (state === 'error' || state === 'unavailable') {
      dialogPanel.setStatus(state === 'unavailable' ? 'INDISPONÍVEL' : 'SEM PERMISSÃO', false);
      if (!ai.inFlight) {
        robot.setMood('idle');
      }
      audio.playChirp('voiceError');
    }
  },
});

const ai = new AIConversationController({
  dialogPanel,
  robot,
  voice,
  audio,
  getPhase: () => phase,
});

const interaction = new VRInteractionManager(
  renderer,
  scene,
  camera,
  space,
  robot,
  dialogPanel,
  audio,
  {
    onStart: startHyperspace,
    onReturnMenu: returnToMenu,
    onRecenter: (pose) => {
      if (phase === 'hyperspace') return;
      const p = pose || interaction.getPlayerPose();
      space.alignToPlayer(p.pos, p.forward);
    },
    onTalkRequest: () => {
      if (phase !== 'orbit') return;
      audio.unlock();
      requestWakeLock();
      if (!voice.isSupported()) {
        dialogPanel.setStatus('INDISPONÍVEL', false);
        audio.playChirp('voiceError');
        return;
      }
      voice.enable();
      voice.setMode('conversation');
      voice.resume();
      robot.setMood('listening');
      dialogPanel.setStatus('OUVINDO...', true);
      audio.playChirp('voiceConfirm');
    },
    onEnterVR: () => {
      requestWakeLock();
      voice.enable();
      const p = interaction.getPlayerPose();
      space.alignToPlayer(p.pos, p.forward);
    },
    onStereoChange: (enabled) => {
      if (enabled) {
        camera.fov = BASE_FOV;
        camera.updateProjectionMatrix();
        setControlsVisible(false);
      } else {
        setControlsVisible(phase === 'menu' && !renderer.xr.isPresenting);
      }
      updateViewportSize();
    },
  }
);

robot.onIntroComplete = () => {
  if (phase !== 'orbit') return;
  const { pos, forward } = interaction.getPlayerPose();
  dialogPanel.open(pos, forward, true);
  audio.playChirp('panelOpen');
  voice.setMode('conversation');

  if (voice.enabled) {
    voice.resume();
    dialogPanel.setStatus('OUVINDO...', true);
    robot.setMood('listening');
  } else {
    dialogPanel.setStatus('', false);
  }
  setHint('Em órbita • Fale sua pergunta ou olhe nos botões do painel');
};

robot.onDialogMessage = (text) => {
  if (phase !== 'orbit' || ai.inFlight) return;
  const micOn = Boolean(voice.enabled && !voice.paused);
  dialogPanel.showText(text, 'ROBO V1', micOn ? 'OUVINDO...' : '', false);
};

window.roboAI = {
  ask: (text) => (phase === 'orbit' ? ai.sendMessage(text) : Promise.resolve(null)),
  say: (text, status = '') => {
    if (phase !== 'orbit') return;
    if (!dialogPanel.group.visible) {
      const { pos, forward } = interaction.getPlayerPose();
      dialogPanel.open(pos, forward, true);
    }
    dialogPanel.showText(text, 'ROBO V1', status, false);
  },
  addUserMessage: (text) => {
    if (phase !== 'orbit') return;
    if (!dialogPanel.group.visible) {
      const { pos, forward } = interaction.getPlayerPose();
      dialogPanel.open(pos, forward, true);
    }
    dialogPanel.showText(text, 'VOCÊ', 'PENSANDO...', true);
  },
  setStatus: (status, micActive) => {
    if (phase !== 'orbit') return;
    dialogPanel.setStatus(status, micActive);
  },
  clear: () => {
    if (phase !== 'orbit') return;
    dialogPanel.clear();
  },
  isOpen: () => phase === 'orbit' && dialogPanel.group.visible,
};

renderer.xr.addEventListener('sessionstart', () => {
  if (hintBar) hintBar.style.opacity = '0';
  setControlsVisible(false);
});

renderer.xr.addEventListener('sessionend', () => {
  if (hintBar) hintBar.style.opacity = '1';
  setControlsVisible(phase === 'menu' && !interaction.stereoMode);
  camera.position.set(0, 1.6, 0);
  camera.rotation.set(0, 0, 0);
  camera.fov = BASE_FOV;
  camera.updateProjectionMatrix();
});

renderer.domElement.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  contextLost = true;
  setHint('Contexto 3D pausado pelo dispositivo — aguardando restauração...');
});

renderer.domElement.addEventListener('webglcontextrestored', () => {
  contextLost = false;
  updateViewportSize();
  setHint(
    phase === 'orbit'
      ? 'Em órbita • Fale sua pergunta ou olhe nos botões do painel'
      : 'Toque em COMEÇAR ou ative VOZ ("começar" / "voltar ao menu")'
  );
});

window.addEventListener('resize', updateViewportSize);
window.addEventListener('orientationchange', () => {
  setTimeout(updateViewportSize, 180);
});

async function loadRobotWithRetry(maxAttempts = 3) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await robot.load('./robo_v1.glb', (evt) => {
        if (evt.total > 0 && loadingText) {
          const pct = Math.max(0, Math.min(100, Math.round((evt.loaded / evt.total) * 100)));
          loadingText.textContent = `Carregando Robo V1 e planeta (${pct}%)...`;
        }
      });
      robotReady = true;
      return true;
    } catch (err) {
      console.warn(`Tentativa ${attempt}/${maxAttempts} ao carregar robo_v1.glb falhou:`, err);
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, 900 * attempt));
      }
    }
  }
  return false;
}

const clock = new THREE.Clock();

async function init() {
  // Load robot & pre-compile all GPU shaders/textures (planet + robot + warp + comets + panel)
  await loadRobotWithRetry();

  if (loadingText) {
    loadingText.textContent = 'Preparando cena 3D...';
  }
  // Yield a frame so updated loading text paints before synchronous shader compilation
  await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

  space.setWarmupVisible(true);
  robot.root.position.set(0.6, 1.3, -2.5);
  robot.root.visible = robotReady;
  dialogPanel.open({ x: 0, y: 1.6, z: 0 }, { x: 0, y: 0, z: -1 }, true);
  dialogPanel.material.opacity = 0.01;
  renderer.compile(scene, camera);
  renderer.render(scene, camera);

  space.setWarmupVisible(false);
  robot.reset();
  dialogPanel.hide();
  appReady = true;

  // Align start menu and planetary vista directly in front of player's initial view
  const initialPose = interaction.getPlayerPose();
  space.alignToPlayer(initialPose.pos, initialPose.forward);

  // Activate phone camera around the player in menu mode (fallback to space background if unavailable)
  cameraFeed.start().then((ok) => {
    if (!ok && phase === 'menu') {
      space.setSpaceVisible(true);
    }
  });

  if (voice.isSupported() && !voice.userDisabled) {
    voice.enable();
  }

  setHint('Olhe para COMEÇAR ou diga "Começar" para iniciar');
  loadingOverlay.classList.add('hidden');

  renderer.setAnimationLoop(() => {
    if (contextLost) return;

    const dt = Math.min(clock.getDelta(), 0.05);
    const elapsed = clock.elapsedTime;

    interaction.update(dt);
    cameraFeed.update(dt, interaction.stereoMode);
    const { pos, forward } = interaction.getPlayerPose();

    if (phase === 'hyperspace') {
      hyperspaceElapsed += dt;
      const progress = Math.min(1, hyperspaceElapsed / HYPERSPACE_DURATION);
      space.updateHyperspace(progress, dt);

      if (!renderer.xr.isPresenting && !interaction.stereoMode) {
        const warpBell = Math.sin(progress * Math.PI);
        camera.fov = BASE_FOV + warpBell * 18;
        camera.updateProjectionMatrix();
      }

      if (progress >= 1) {
        phase = 'orbit';
        interaction.setPhase('orbit');
        space.finishHyperspace();
        audio.setAmbientOrbit(true);
        voice.resume();

        if (!renderer.xr.isPresenting && !interaction.stereoMode) {
          camera.fov = BASE_FOV;
          camera.updateProjectionMatrix();
        }

        setHint(
          robotReady
            ? 'Em órbita • Toque no robô ou diga "voltar ao menu"'
            : 'Em órbita • Reconectando unidade Robo V1...'
        );

        if (!robotReady && !robotRetrying) {
          robotRetrying = true;
          loadRobotWithRetry(2).finally(() => {
            robotRetrying = false;
          });
        }
      }
    }

    if (phase === 'orbit' && robotReady && !robotArrived) {
      robotArrived = true;
      setHint('Em órbita • Fale sua pergunta ou use os botões do painel');
      robot.arriveFromBehind(pos, forward);
      dialogPanel.open(pos, forward, true);
      audio.playChirp('panelOpen');
      voice.setMode('conversation');
      if (voice.enabled) {
        voice.resume();
        dialogPanel.setStatus('OUVINDO...', true);
      } else {
        dialogPanel.setStatus('', false);
      }
      dialogPanel.open(pos, forward, true);
      audio.playChirp('panelOpen');
      voice.setMode('conversation');
      if (voice.enabled) {
        voice.resume();
        dialogPanel.setStatus('OUVINDO...', true);
      } else {
        dialogPanel.setStatus('ONLINE', false);
      }
    }

    space.update(dt, elapsed, phase);
    robot.update(dt, elapsed, pos, forward);
    robot.getWorldPosition(_robotWorldPos);
    audio.updateSpatial(camera, _robotWorldPos);
    dialogPanel.update(dt, elapsed);

    if (interaction.stereoMode && !renderer.xr.isPresenting) {
      wasStereo = true;
      stereoEffect.render(scene, camera);
    } else {
      if (wasStereo) {
        wasStereo = false;
        renderer.setScissorTest(false);
        renderer.setViewport(0, 0, window.innerWidth, window.innerHeight);
      }
      renderer.render(scene, camera);
    }
  });
}

init();
