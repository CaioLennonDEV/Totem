import * as THREE from 'three';
import { XRControllerModelFactory } from 'three/addons/webxr/XRControllerModelFactory.js';

const ZEE = new THREE.Vector3(0, 0, 1);
const SENSOR_Q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -PI/2 around X
const TEMP_EULER = new THREE.Euler();
const TEMP_Q0 = new THREE.Quaternion();
const TARGET_QUAT = new THREE.Quaternion();
const TEMP_VEC_A = new THREE.Vector3();
const CTRL_WORLD_POS = new THREE.Vector3();
const CENTER_NDC = new THREE.Vector2(0, 0);

const DWELL_DURATION = 1.5;

export class VRInteractionManager {
  constructor(renderer, scene, camera, space, robot, dialogPanel, audio, callbacks = {}) {
    this.renderer = renderer;
    this.scene = scene;
    this.camera = camera;
    this.space = space;
    this.robot = robot;
    this.dialogPanel = dialogPanel;
    this.audio = audio;
    this.callbacks = callbacks || {};

    this.phase = 'menu'; // 'menu' | 'hyperspace' | 'orbit'

    this.playerRig = new THREE.Group();
    this.playerRig.position.set(0, 0, 0);
    this.playerRig.add(this.camera);
    this.scene.add(this.playerRig);

    this.raycaster = new THREE.Raycaster();
    this.tempMatrix = new THREE.Matrix4();
    this.controllers = [];
    this.petCooldown = 0;

    // Pre-allocated scratch pose objects for zero-GC getPlayerPose()
    this._posePos = new THREE.Vector3();
    this._poseQuat = new THREE.Quaternion();
    this._poseFwd = new THREE.Vector3(0, 0, -1);

    // Desktop / touch look-only state (walking disabled)
    this.activePointerId = null;
    this.isDragging = false;
    this.dragMoved = false;
    this.longPressTimer = null;
    this.longPressTriggered = false;
    this.lastPointer = { x: 0, y: 0 };
    this.yaw = 0;
    this.pitch = -0.02;
    this.pointerNdc = new THREE.Vector2();

    // Mobile VR (Cardboard Stereo + Gyroscope fallback)
    this.webxrSupported = false;
    this.xrSession = null;
    this.stereoMode = false;
    this.gyroEnabled = false;
    this.gyroCalibrated = false;
    this._gyroFirstFrame = true;
    this._gyroReceivedEvent = false;
    this._gyroTimeout = null;
    this._recalibrateTimer = null;
    this.gyroAngles = null;

    // Gaze reticle + dwell-to-select state
    this.hoveredObject = null;
    this.lastHoverSoundAt = 0;
    this.dwellTarget = null;
    this.dwellElapsed = 0;
    this.dwellCooldown = 0;
    this.reticleHoverBlend = 0;
    this.gazeReticle = null;
    this.gazeReticleMat = null;

    this.vrBtn = document.getElementById('btn-vr');
    this.gyroBtn = document.getElementById('btn-gyro');
    this.recenterBtn = document.getElementById('btn-recenter');
    this.muteBtn = document.getElementById('btn-mute');
    this.exitStereoBtn = document.getElementById('btn-exit-stereo');
    this.reticles = document.getElementById('cardboard-reticles');
    this.toastEl = document.getElementById('vr-toast');
    this._toastTimer = null;

    this._onDeviceOrientation = this._onDeviceOrientation.bind(this);
    this._onOrientationChange = this._onOrientationChange.bind(this);
    this._onFullscreenChange = this._onFullscreenChange.bind(this);

    this._createGazeReticle();
    this._setupWebXR();
    this._setupMobileVRButtons();
    this._setupPointerControls();
    this._tryAutoEnableGyro();
  }

  _tryAutoEnableGyro() {
    // Automatically enable gyroscope on devices that do not require an explicit iOS permission prompt
    if (
      typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission !== 'function'
    ) {
      this._enableGyro(true);
    }
  }

  setPhase(phase) {
    this.phase = phase;
    this._resetGazeState();
  }

  _showToast(message, durationMs = 2000) {
    if (!this.toastEl || this.stereoMode || this.renderer.xr.isPresenting) return;
    this.toastEl.textContent = message;
    this.toastEl.classList.add('visible');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => {
      this.toastEl?.classList.remove('visible');
    }, durationMs);
  }

  _createGazeReticle() {
    this.gazeReticleMat = new THREE.ShaderMaterial({
      uniforms: {
        uProgress: { value: 0 },
        uHover: { value: 0 },
        uBaseColor: { value: new THREE.Color('#7cf4ff') },
        uFillColor: { value: new THREE.Color('#4dff9f') },
      },
      vertexShader: `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uProgress;
        uniform float uHover;
        uniform vec3 uBaseColor;
        uniform vec3 uFillColor;
        varying vec2 vUv;

        void main() {
          vec2 p = vUv * 2.0 - 1.0;
          float r = length(p);
          if (r > 1.0) discard;

          // Center crisp dot
          float dotRadius = mix(0.18, 0.14, uHover);
          float dotMask = 1.0 - smoothstep(dotRadius - 0.05, dotRadius + 0.04, r);

          // Outer ring expands slightly on hover
          float ringCenter = mix(0.38, 0.68, uHover);
          float ringHalf = mix(0.055, 0.075, uHover);
          float ringDist = abs(r - ringCenter);
          float baseRing = (1.0 - smoothstep(ringHalf - 0.03, ringHalf + 0.03, ringDist)) * mix(0.65, 0.4, uHover);

          // Clockwise dwell progress arc from 12 o'clock
          float angle = mod(atan(p.x, p.y) + 6.2831853, 6.2831853) / 6.2831853;
          float arcThick = 0.105;
          float arcDist = abs(r - ringCenter);
          float arcBand = 1.0 - smoothstep(arcThick - 0.035, arcThick + 0.035, arcDist);
          float arcSweep = step(angle, uProgress) * step(0.004, uProgress);
          float progressArc = arcBand * arcSweep;

          vec3 col = mix(uBaseColor, vec3(1.0), dotMask * 0.9);
          vec3 progressCol = mix(uBaseColor, uFillColor, clamp(uProgress * 1.15, 0.0, 1.0));
          col = mix(col, progressCol, progressArc);

          float alpha = clamp(dotMask * 0.95 + baseRing + progressArc * 0.98, 0.0, 1.0);
          if (alpha < 0.02) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });

    this.gazeReticle = new THREE.Mesh(new THREE.PlaneGeometry(0.095, 0.095), this.gazeReticleMat);
    this.gazeReticle.position.set(0, 0, -2.0);
    this.gazeReticle.renderOrder = 1000;
    this.gazeReticle.frustumCulled = false;
    this.gazeReticle.visible = false;
    this.camera.add(this.gazeReticle);
  }

  _setupWebXR() {
    this.renderer.xr.enabled = true;

    const modelFactory = new XRControllerModelFactory();
    const rayGeo = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -6),
    ]);

    for (let i = 0; i < 2; i++) {
      const controller = this.renderer.xr.getController(i);
      const rayMat = new THREE.LineBasicMaterial({
        color: '#4de8ff',
        transparent: true,
        opacity: 0.78,
      });
      const rayLine = new THREE.Line(rayGeo, rayMat);
      controller.add(rayLine);

      const dot = new THREE.Mesh(
        new THREE.SphereGeometry(0.018, 12, 12),
        new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false })
      );
      dot.visible = false;
      this.scene.add(dot);

      controller.userData = { index: i, rayLine, dot };
      controller.addEventListener('selectstart', () => this._onControllerSelect(controller));
      controller.addEventListener('connected', (e) => {
        controller.userData.inputSource = e.data;
      });
      controller.addEventListener('disconnected', () => {
        controller.userData.inputSource = null;
      });

      this.playerRig.add(controller);
      this.controllers.push(controller);

      const grip = this.renderer.xr.getControllerGrip(i);
      grip.add(modelFactory.createControllerModel(grip));
      this.playerRig.add(grip);
    }
  }

  _setupMobileVRButtons() {
    // Register all button click listeners synchronously BEFORE async WebXR capability check
    if (this.vrBtn) {
      this.vrBtn.textContent = 'MODO VR (TELA DIVIDIDA)';
      this.vrBtn.addEventListener('click', async () => {
        this.audio?.unlock();
        if (this.webxrSupported) {
          await this._toggleNativeWebXR();
        } else {
          await this._toggleStereoCardboard();
        }
      });
    }

    if (this.gyroBtn) {
      this.gyroBtn.addEventListener('click', async () => {
        this.audio?.unlock();
        if (this.gyroEnabled) {
          this._disableGyro();
        } else {
          await this._enableGyro();
        }
      });
    }

    if (this.recenterBtn) {
      this.recenterBtn.addEventListener('click', () => {
        this.audio?.unlock();
        this.recenter();
      });
    }

    if (this.muteBtn) {
      this.muteBtn.addEventListener('click', () => {
        const nextMuted = !this.audio?.muted;
        this.audio?.setMuted(nextMuted);
        if (!nextMuted) this.audio?.unlock();
        this.muteBtn.textContent = nextMuted ? 'SOM: OFF' : 'SOM: ON';
        this.muteBtn.classList.toggle('active', !nextMuted);
      });
    }

    if (this.exitStereoBtn) {
      this.exitStereoBtn.addEventListener('click', () => {
        if (this.stereoMode) {
          this._toggleStereoCardboard();
        }
      });
    }

    document.addEventListener('fullscreenchange', this._onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', this._onFullscreenChange);
    window.addEventListener('orientationchange', this._onOrientationChange);
    if (screen.orientation && typeof screen.orientation.addEventListener === 'function') {
      screen.orientation.addEventListener('change', this._onOrientationChange);
    }

    // Async WebXR capability detection
    this._detectWebXR();
  }

  async _detectWebXR() {
    if (!navigator.xr) return;
    try {
      this.webxrSupported = await navigator.xr.isSessionSupported('immersive-vr');
    } catch {
      this.webxrSupported = false;
    }

    if (this.webxrSupported) {
      if (this.vrBtn) this.vrBtn.textContent = 'ENTRAR EM VR';
      if (this.gyroBtn) this.gyroBtn.style.display = 'none';
    }
  }

  _onFullscreenChange() {
    const isFs = Boolean(document.fullscreenElement || document.webkitFullscreenElement);
    if (!isFs && this.stereoMode) {
      this._setStereoMode(false);
      this._unlockOrientation();
    }
  }

  _onOrientationChange() {
    if (this.gyroEnabled) {
      this._scheduleRecalibrate(200);
    }
  }

  _scheduleRecalibrate(delayMs = 200) {
    clearTimeout(this._recalibrateTimer);
    this._recalibrateTimer = setTimeout(() => {
      if (this.gyroEnabled) {
        this.gyroCalibrated = false;
      }
    }, delayMs);
  }

  _unlockOrientation() {
    try {
      if (screen.orientation && typeof screen.orientation.unlock === 'function') {
        screen.orientation.unlock();
      }
    } catch {
      // Orientation unlock unsupported or not locked
    }
  }

  async _toggleNativeWebXR() {
    if (this.xrSession) {
      await this.xrSession.end();
      return;
    }
    try {
      const session = await navigator.xr.requestSession('immersive-vr', {
        optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking'],
      });
      this.xrSession = session;
      session.addEventListener('end', () => {
        this.xrSession = null;
        this.yaw = 0;
        this.pitch = -0.02;
        if (this.vrBtn) {
          this.vrBtn.textContent = 'ENTRAR EM VR';
          this.vrBtn.classList.remove('active');
        }
        this._resetGazeState();
      });
      await this.renderer.xr.setSession(session);
      if (this.vrBtn) {
        this.vrBtn.textContent = 'SAIR DO VR';
        this.vrBtn.classList.add('active');
      }
      this.callbacks.onEnterVR?.();
    } catch (err) {
      console.warn('Falha ao iniciar WebXR nativo, usando tela dividida:', err);
      this.webxrSupported = false;
      if (this.gyroBtn) this.gyroBtn.style.display = '';
      await this._toggleStereoCardboard();
    }
  }

  async _toggleStereoCardboard() {
    if (this.stereoMode) {
      this._setStereoMode(false);
      const exitFs = document.exitFullscreen || document.webkitExitFullscreen;
      if ((document.fullscreenElement || document.webkitFullscreenElement) && exitFs) {
        try {
          await Promise.resolve(exitFs.call(document)).catch(() => {});
        } catch {
          // Ignore exit errors
        }
      }
      this._unlockOrientation();
      return;
    }

    // 1. Request fullscreen synchronously BEFORE any await to preserve transient user gesture
    const rootEl = document.documentElement;
    const reqFs = rootEl.requestFullscreen || rootEl.webkitRequestFullscreen;
    let fsPromise = Promise.resolve();
    if (reqFs) {
      try {
        fsPromise = Promise.resolve(reqFs.call(rootEl)).catch(() => {});
      } catch {
        fsPromise = Promise.resolve();
      }
    }

    // 2. Enable gyroscope (handles iOS permission prompt if required)
    await this._enableGyro();

    // 3. Activate stereo split-screen mode & notify listeners
    this._setStereoMode(true);
    this.callbacks.onEnterVR?.();

    // 4. Wait for fullscreen settlement, then lock landscape and recalibrate gyro
    await fsPromise;
    if (this.stereoMode && screen.orientation && typeof screen.orientation.lock === 'function') {
      screen.orientation
        .lock('landscape')
        .then(() => {
          this._scheduleRecalibrate(200);
        })
        .catch(() => {});
    }
  }

  _setStereoMode(enabled) {
    const next = Boolean(enabled);
    if (this.stereoMode === next) return;
    this.stereoMode = next;

    if (this.vrBtn) {
      this.vrBtn.classList.toggle('active', next);
      this.vrBtn.textContent = next ? 'SAIR DA TELA DIVIDIDA' : 'MODO VR (TELA DIVIDIDA)';
    }
    if (this.reticles) {
      this.reticles.classList.toggle('visible', next);
    }
    document.body.classList.toggle('stereo-active', next);
    this._resetGazeState();

    this.callbacks.onStereoChange?.(next);
  }

  async _enableGyro(silent = false) {
    if (
      typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission === 'function'
    ) {
      if (silent) return;
      try {
        const perm = await DeviceOrientationEvent.requestPermission();
        if (perm !== 'granted') {
          this._showToast('Permissão do giroscópio negada');
          return;
        }
      } catch {
        return;
      }
    }

    if (this.gyroEnabled) {
      this.gyroCalibrated = false;
      return;
    }

    this.gyroEnabled = true;
    this.gyroCalibrated = false;
    this._gyroFirstFrame = true;
    this._gyroReceivedEvent = false;

    if (this.gyroBtn) {
      this.gyroBtn.textContent = 'GIROSCÓPIO: ON';
      this.gyroBtn.classList.add('active');
    }
    window.addEventListener('deviceorientation', this._onDeviceOrientation);

    // Fallback if device never emits orientation events within 1.5s
    clearTimeout(this._gyroTimeout);
    this._gyroTimeout = setTimeout(() => {
      if (this.gyroEnabled && !this._gyroReceivedEvent) {
        this._disableGyro(silent ? 'GIROSCÓPIO: OFF' : 'GIROSCÓPIO: INDISPONÍVEL');
        if (!silent) {
          this._showToast('Giroscópio indisponível — arraste para olhar');
        }
      }
    }, 1500);
  }

  _disableGyro(customLabel = 'GIROSCÓPIO: OFF') {
    if (this.gyroEnabled && this._gyroReceivedEvent) {
      // Preserve current view direction seamlessly when switching back to manual look
      this.playerRig.updateMatrixWorld(true);
      this.camera.getWorldDirection(TEMP_VEC_A);
      this.yaw = Math.atan2(-TEMP_VEC_A.x, -TEMP_VEC_A.z);
      this.pitch = THREE.MathUtils.clamp(
        Math.asin(THREE.MathUtils.clamp(TEMP_VEC_A.y, -1, 1)),
        -1.1,
        1.1
      );
    }

    this.gyroEnabled = false;
    this.gyroCalibrated = false;
    this._gyroFirstFrame = true;
    this._gyroReceivedEvent = false;
    this.gyroAngles = null;

    clearTimeout(this._gyroTimeout);
    this._gyroTimeout = null;
    clearTimeout(this._recalibrateTimer);
    this._recalibrateTimer = null;

    if (this.gyroBtn) {
      this.gyroBtn.textContent = customLabel;
      this.gyroBtn.classList.remove('active');
    }
    window.removeEventListener('deviceorientation', this._onDeviceOrientation);
    this.playerRig.rotation.y = this.yaw;
    this.camera.rotation.set(this.pitch, 0, 0);
  }

  _onDeviceOrientation(event) {
    if (event.alpha === null && event.beta === null && event.gamma === null) return;
    if (!this._gyroReceivedEvent) {
      this._gyroReceivedEvent = true;
      clearTimeout(this._gyroTimeout);
      this._gyroTimeout = null;
    }
    this.gyroAngles = {
      alpha: event.alpha || 0,
      beta: event.beta || 0,
      gamma: event.gamma || 0,
    };
  }

  recenter() {
    if (!this.renderer.xr.isPresenting && this.gyroEnabled && this.gyroAngles) {
      TEMP_VEC_A.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
      if (Math.hypot(TEMP_VEC_A.x, TEMP_VEC_A.z) >= 0.3) {
        const sensorYaw = Math.atan2(-TEMP_VEC_A.x, -TEMP_VEC_A.z);
        this.playerRig.rotation.y = -sensorYaw;
        this.gyroCalibrated = true;
      } else {
        this.gyroCalibrated = false;
      }
    }

    const pose = this.getPlayerPose();
    this.audio?.playChirp('click');
    this._showToast('Câmera centralizada');
    this.callbacks.onRecenter?.(pose);
  }

  _setupPointerControls() {
    const dom = this.renderer.domElement;

    const cancelDrag = () => {
      this.isDragging = false;
      this.activePointerId = null;
      clearTimeout(this.longPressTimer);
      this.longPressTimer = null;
    };

    dom.addEventListener('pointerdown', (e) => {
      if (this.activePointerId !== null) return;
      this.audio?.unlock();
      this.activePointerId = e.pointerId;
      this.isDragging = true;
      this.dragMoved = false;
      this.longPressTriggered = false;
      this.lastPointer = { x: e.clientX, y: e.clientY };

      // Long-press (850ms) in gyro/stereo mode acts as a quick recenter gesture
      clearTimeout(this.longPressTimer);
      if ((this.stereoMode || this.gyroEnabled) && !this.renderer.xr.isPresenting) {
        this.longPressTimer = setTimeout(() => {
          if (this.isDragging && !this.dragMoved) {
            this.longPressTriggered = true;
            this.recenter();
          }
        }, 850);
      }
    });

    window.addEventListener('pointermove', (e) => {
      if (this.renderer.xr.isPresenting) return;

      if (this.isDragging && e.pointerId === this.activePointerId) {
        const dx = e.clientX - this.lastPointer.x;
        const dy = e.clientY - this.lastPointer.y;
        if (Math.hypot(dx, dy) > 10) {
          this.dragMoved = true;
          clearTimeout(this.longPressTimer);
          this.longPressTimer = null;
        }

        if (!this.gyroEnabled) {
          this.yaw -= dx * 0.004;
          this.pitch = THREE.MathUtils.clamp(this.pitch - dy * 0.0035, -1.1, 1.1);
        }
        this.lastPointer = { x: e.clientX, y: e.clientY };
        return;
      }

      // Desktop mouse hover feedback when not dragging and not in stereo mode
      if (!this.stereoMode && e.pointerType === 'mouse' && e.target === dom) {
        this.pointerNdc.x = (e.clientX / window.innerWidth) * 2 - 1;
        this.pointerNdc.y = -(e.clientY / window.innerHeight) * 2 + 1;
        const targets = this._getInteractables();
        if (targets.length > 0) {
          this.raycaster.setFromCamera(this.pointerNdc, this.camera);
          const hits = this.raycaster.intersectObjects(targets, false);
          this._setHoverTarget(hits.length > 0 ? hits[0].object : null);
        } else {
          this._setHoverTarget(null);
        }
      }
    });

    window.addEventListener('pointerup', (e) => {
      if (!this.isDragging || e.pointerId !== this.activePointerId) return;
      const moved = this.dragMoved;
      const wasLongPress = this.longPressTriggered;
      cancelDrag();

      if (moved || wasLongPress || this.renderer.xr.isPresenting) return;
      if (e.target !== dom) return;

      if (this.stereoMode) {
        // In split-screen Cardboard mode, tap triggers gaze center
        this.pointerNdc.set(0, 0);
      } else {
        this.pointerNdc.x = (e.clientX / window.innerWidth) * 2 - 1;
        this.pointerNdc.y = -(e.clientY / window.innerHeight) * 2 + 1;
      }

      this.raycaster.setFromCamera(this.pointerNdc, this.camera);
      this._handleRaycastInteraction(null);
    });

    window.addEventListener('pointercancel', (e) => {
      if (e.pointerId === this.activePointerId) {
        cancelDrag();
      }
    });

    window.addEventListener('blur', cancelDrag);
  }

  _getInteractables() {
    if (this.phase === 'menu') {
      return this.space?.startButtonMesh ? [this.space.startButtonMesh] : [];
    }
    if (this.phase === 'orbit') {
      const list = [];
      if (this.robot?.root?.visible && this.robot.hitbox) {
        list.push(this.robot.hitbox);
      }
      if (this.dialogPanel?.group?.visible && Array.isArray(this.dialogPanel.actionButtons)) {
        for (const btn of this.dialogPanel.actionButtons) {
          list.push(btn);
        }
      }
      return list;
    }
    return [];
  }

  _setHoverTarget(objOrNull) {
    const next = objOrNull || null;
    if (next === this.hoveredObject) return;

    this.hoveredObject = next;

    this.space?.setHoveredStart?.(Boolean(next?.userData?.isStartButton));
    this.robot?.setHovered?.(Boolean(next?.userData?.isRobot));
    this.dialogPanel?.setHoveredButton?.(next?.userData?.panelAction ? next : null);

    if (!this.stereoMode && !this.renderer.xr.isPresenting) {
      this.renderer.domElement.style.cursor = next ? 'pointer' : '';
    }

    if (next) {
      const now = performance.now();
      if (now - this.lastHoverSoundAt > 140) {
        this.lastHoverSoundAt = now;
        this.audio?.playChirp('hover');
      }
    }
  }

  _resetGazeState() {
    this.dwellTarget = null;
    this.dwellElapsed = 0;
    this.reticleHoverBlend = 0;
    this._setHoverTarget(null);
    if (this.gazeReticleMat) {
      this.gazeReticleMat.uniforms.uProgress.value = 0;
      this.gazeReticleMat.uniforms.uHover.value = 0;
    }
  }

  _pulseHaptics(controller, intensity = 0.6, durationMs = 70) {
    const src = controller?.userData?.inputSource;
    const actuator = src?.gamepad?.hapticActuators?.[0];
    if (actuator && typeof actuator.pulse === 'function') {
      actuator.pulse(intensity, durationMs).catch(() => {});
    }
  }

  _onControllerSelect(controller) {
    this.audio?.unlock();
    this.tempMatrix.identity().extractRotation(controller.matrixWorld);
    this.raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
    this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(this.tempMatrix);
    this._handleRaycastInteraction(controller);
  }

  _triggerObject(obj, controller = null) {
    if (!obj || !obj.userData) return false;

    if (obj.userData.isStartButton && this.phase === 'menu') {
      this.audio?.playChirp('click');
      this._pulseHaptics(controller, 0.8, 90);
      this.callbacks.onStart?.();
      return true;
    }

    if (obj.userData.panelAction && this.phase === 'orbit') {
      const action = obj.userData.panelAction;
      this._pulseHaptics(controller, 0.75, 80);
      if (action === 'talk') {
        this.audio?.playChirp('click');
        this.callbacks.onTalkRequest?.();
      } else if (action === 'recenter') {
        this.recenter();
      } else if (action === 'menu') {
        this.audio?.playChirp('click');
        this.callbacks.onReturnMenu?.();
      }
      return true;
    }

    if (obj.userData.isRobot && this.phase === 'orbit') {
      this.robot?.reactHappy('greet');
      this._pulseHaptics(controller, 0.85, 110);
      return true;
    }

    return false;
  }

  _handleRaycastInteraction(controller) {
    const targets = this._getInteractables();
    if (targets.length === 0) return;

    const hits = this.raycaster.intersectObjects(targets, false);
    if (hits.length === 0) return;

    this._triggerObject(hits[0].object, controller);
  }

  getPlayerPose() {
    this.playerRig.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);
    this.camera.getWorldPosition(this._posePos);
    this.camera.getWorldQuaternion(this._poseQuat);

    this._poseFwd.set(0, 0, -1).applyQuaternion(this._poseQuat);
    this._poseFwd.y = 0;
    if (this._poseFwd.lengthSq() < 0.001) {
      this._poseFwd.set(0, 0, -1);
    } else {
      this._poseFwd.normalize();
    }

    return { pos: this._posePos, forward: this._poseFwd };
  }

  _updateGazeReticle(dt) {
    const showGaze =
      (this.stereoMode || this.gyroEnabled || this.phase === 'menu') &&
      !this.renderer.xr.isPresenting &&
      this.phase !== 'hyperspace';
    if (!this.gazeReticle) return;

    this.gazeReticle.visible = showGaze;
    if (!showGaze) {
      if (this.dwellTarget) this._resetGazeState();
      return;
    }

    if (this.dwellCooldown > 0) {
      this.dwellCooldown = Math.max(0, this.dwellCooldown - dt);
    }

    this.playerRig.updateMatrixWorld(true);
    this.camera.updateMatrixWorld(true);

    const targets = this._getInteractables();
    let hit = null;
    if (targets.length > 0) {
      this.raycaster.setFromCamera(CENTER_NDC, this.camera);
      const hits = this.raycaster.intersectObjects(targets, false);
      if (hits.length > 0 && hits[0].distance < 8) {
        hit = hits[0];
      }
    }

    let hitObj = hit ? hit.object : null;
    if (this.stereoMode || this.gyroEnabled || hitObj) {
      this._setHoverTarget(hitObj);
    } else if (this.hoveredObject) {
      hitObj = this.hoveredObject;
    }

    // Position 3D reticle at exact target depth with constant angular size (eliminates Cardboard diplopia)
    const targetDist = hit ? Math.max(0.55, hit.distance - 0.02) : 2.0;
    this.gazeReticle.position.set(0, 0, -targetDist);
    this.gazeReticle.scale.setScalar(targetDist * 0.5);

    const hoverTarget = hitObj ? 1 : 0;
    this.reticleHoverBlend += (hoverTarget - this.reticleHoverBlend) * Math.min(1, dt * 14);
    this.gazeReticleMat.uniforms.uHover.value = this.reticleHoverBlend;

    if (hitObj && this.dwellCooldown === 0) {
      if (this.dwellTarget !== hitObj) {
        this.dwellTarget = hitObj;
        this.dwellElapsed = 0;
      } else {
        this.dwellElapsed += dt;
      }

      const progress = Math.min(1, this.dwellElapsed / DWELL_DURATION);
      this.gazeReticleMat.uniforms.uProgress.value = progress;

      if (progress >= 1) {
        const triggered = this._triggerObject(hitObj, null);
        this.dwellElapsed = 0;
        this.dwellTarget = null;
        this.gazeReticleMat.uniforms.uProgress.value = 0;
        if (triggered) {
          this.dwellCooldown = hitObj.userData?.isRobot ? 2.6 : 1.6;
        }
      }
    } else {
      // Soft grace decay on brief head jitter
      this.dwellElapsed = Math.max(0, this.dwellElapsed - dt * 3.2);
      if (this.dwellElapsed === 0) {
        this.dwellTarget = null;
      }
      this.gazeReticleMat.uniforms.uProgress.value = Math.min(1, this.dwellElapsed / DWELL_DURATION);
    }
  }

  update(dt) {
    if (this.petCooldown > 0) {
      this.petCooldown = Math.max(0, this.petCooldown - dt);
    }

    if (this.renderer.xr.isPresenting) {
      if (this.gazeReticle) this.gazeReticle.visible = false;
      this._updateVRControllers();
      return;
    }

    if (this.gyroEnabled && this.gyroAngles) {
      const alpha = THREE.MathUtils.degToRad(this.gyroAngles.alpha);
      const beta = THREE.MathUtils.degToRad(this.gyroAngles.beta);
      const gamma = THREE.MathUtils.degToRad(this.gyroAngles.gamma);
      const orientAngle =
        screen.orientation && typeof screen.orientation.angle === 'number'
          ? screen.orientation.angle
          : window.orientation || 0;
      const orient = THREE.MathUtils.degToRad(orientAngle);

      TEMP_EULER.set(beta, alpha, -gamma, 'YXZ');
      TARGET_QUAT.setFromEuler(TEMP_EULER);
      TARGET_QUAT.multiply(SENSOR_Q1);
      TARGET_QUAT.multiply(TEMP_Q0.setFromAxisAngle(ZEE, -orient));

      if (this._gyroFirstFrame) {
        this.camera.quaternion.copy(TARGET_QUAT);
        this._gyroFirstFrame = false;
      } else {
        const smooth = 1 - Math.exp(-26 * dt);
        this.camera.quaternion.slerp(TARGET_QUAT, smooth);
      }

      if (!this.gyroCalibrated) {
        TEMP_VEC_A.set(0, 0, -1).applyQuaternion(this.camera.quaternion);
        // Ignore calibration when phone is held flat / aimed straight down or up
        if (Math.hypot(TEMP_VEC_A.x, TEMP_VEC_A.z) >= 0.3) {
          const sensorYaw = Math.atan2(-TEMP_VEC_A.x, -TEMP_VEC_A.z);
          this.playerRig.rotation.y = -sensorYaw;
          this.gyroCalibrated = true;
          if (this.phase !== 'hyperspace') {
            this.callbacks.onRecenter?.(this.getPlayerPose());
          }
        }
      }

      this._updateGazeReticle(dt);
      return;
    }

    this.playerRig.rotation.y = this.yaw;
    this.camera.rotation.set(this.pitch, 0, 0);
    this._updateGazeReticle(dt);
  }

  _updateVRControllers() {
    const interactables = this._getInteractables();
    let anyHovered = null;

    for (const controller of this.controllers) {
      const { dot, rayLine } = controller.userData;
      rayLine.visible = this.phase !== 'hyperspace';

      if (interactables.length > 0 && this.phase !== 'hyperspace') {
        this.tempMatrix.identity().extractRotation(controller.matrixWorld);
        this.raycaster.ray.origin.setFromMatrixPosition(controller.matrixWorld);
        this.raycaster.ray.direction.set(0, 0, -1).applyMatrix4(this.tempMatrix);

        const hits = this.raycaster.intersectObjects(interactables, false);
        if (hits.length > 0 && hits[0].distance < 8) {
          dot.visible = true;
          dot.position.copy(hits[0].point);
          rayLine.scale.z = Math.max(0.05, hits[0].distance / 6);
          if (!anyHovered) anyHovered = hits[0].object;
        } else {
          dot.visible = false;
          rayLine.scale.z = 1;
        }
      } else {
        dot.visible = false;
        rayLine.scale.z = 1;
      }

      if (this.phase === 'orbit' && this.robot?.root?.visible && this.petCooldown === 0) {
        controller.getWorldPosition(CTRL_WORLD_POS);
        this.robot.getWorldPosition
          ? this.robot.getWorldPosition(TEMP_VEC_A)
          : this.robot.root.getWorldPosition(TEMP_VEC_A);
        if (CTRL_WORLD_POS.distanceTo(TEMP_VEC_A) < 0.55) {
          if (this.robot.reactHappy('pet')) {
            this._pulseHaptics(controller, 0.9, 130);
            this.petCooldown = 1.4;
          }
        }
      }
    }

    this._setHoverTarget(anyHovered);
  }
}
