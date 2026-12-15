import * as THREE from 'three';

const CAM_POS = new THREE.Vector3();
const CAM_FWD = new THREE.Vector3();
const CAM_UP = new THREE.Vector3();
const CAM_QUAT = new THREE.Quaternion();

/**
 * Spatialized Web Audio synthesizer for hyperspace warp, robot companion,
 * deep-space ambience, and VR UX earcons.
 */
export class RobotAudio {
  constructor() {
    this.ctx = null;
    this.masterGain = null;
    this.robotPanner = null;

    this.hoverOsc = null;
    this.hoverGain = null;

    this.ambientGain = null;
    this.ambientNodes = [];
    this.ambientActive = false;

    this.noiseBuffer = null;
    this.hyperspaceEntries = [];
    this.muted = false;

    this._onVisibilityChange = this._onVisibilityChange.bind(this);
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this._onVisibilityChange);
    }
  }

  _onVisibilityChange() {
    if (!this.ctx) return;
    if (document.visibilityState === 'hidden') {
      if (this.ctx.state === 'running') {
        this.ctx.suspend().catch(() => {});
      }
    } else if (!this.muted && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  unlock() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      this.ctx = new AudioCtx();

      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.muted ? 0 : 1;
      this.masterGain.connect(this.ctx.destination);

      this._initRobotPanner();
      this._initHoverHum();
      this._initAmbientPad();
      this._createNoiseBuffer();
    }

    if (!this.muted && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  _initRobotPanner() {
    if (!this.ctx || !this.masterGain) return;
    if (typeof this.ctx.createPanner === 'function') {
      const panner = this.ctx.createPanner();
      panner.panningModel = 'HRTF';
      panner.distanceModel = 'inverse';
      panner.refDistance = 1.25;
      panner.maxDistance = 18;
      panner.rolloffFactor = 0.9;
      this._setPannerPosition(panner, 0.5, 1.3, -2.0);
      panner.connect(this.masterGain);
      this.robotPanner = panner;
    } else {
      this.robotPanner = this.masterGain;
    }
  }

  _setPannerPosition(panner, x, y, z) {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return;
    const now = this.ctx?.currentTime ?? 0;
    if (panner.positionX) {
      panner.positionX.setTargetAtTime(x, now, 0.03);
      panner.positionY.setTargetAtTime(y, now, 0.03);
      panner.positionZ.setTargetAtTime(z, now, 0.03);
    } else if (typeof panner.setPosition === 'function') {
      panner.setPosition(x, y, z);
    }
  }

  _initHoverHum() {
    if (!this.ctx) return;
    const osc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const gain = this.ctx.createGain();

    osc.type = 'triangle';
    osc.frequency.value = 82;

    filter.type = 'lowpass';
    filter.frequency.value = 210;

    gain.gain.value = 0;

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.robotPanner || this.masterGain);
    osc.start();

    this.hoverOsc = osc;
    this.hoverGain = gain;
  }

  _initAmbientPad() {
    if (!this.ctx || !this.masterGain) return;
    const padGain = this.ctx.createGain();
    padGain.gain.value = 0;

    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.value = 260;

    filter.connect(padGain);
    padGain.connect(this.masterGain);

    // Subtle warm cosmic fifth chord (C2, G2, slightly detuned C3)
    const freqs = [65.41, 98.0, 131.2];
    const gains = [0.45, 0.35, 0.2];
    freqs.forEach((f, idx) => {
      const osc = this.ctx.createOscillator();
      const g = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = f;
      g.gain.value = gains[idx];
      osc.connect(g);
      g.connect(filter);
      osc.start();
      this.ambientNodes.push(osc, g);
    });

    this.ambientGain = padGain;
    if (this.ambientActive && !this.muted) {
      this.ambientGain.gain.setTargetAtTime(0.018, this.ctx.currentTime, 0.6);
    }
  }

  _createNoiseBuffer() {
    if (!this.ctx) return;
    const length = Math.floor(this.ctx.sampleRate * 1.2);
    const buffer = this.ctx.createBuffer(1, length, this.ctx.sampleRate);
    const data = buffer.getChannelData(0);
    // Slightly smoothed pink-ish noise so warp rush sounds rich on phone speakers
    let prev = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      prev = prev * 0.72 + white * 0.28;
      data[i] = prev * 1.6;
    }
    this.noiseBuffer = buffer;
  }

  setMuted(muted) {
    this.muted = Boolean(muted);
    if (!this.ctx || !this.masterGain) return;
    const now = this.ctx.currentTime;
    this.masterGain.gain.setTargetAtTime(this.muted ? 0 : 1, now, 0.04);
    if (this.muted) {
      this.stopHyperspace();
    } else if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
  }

  setAmbientOrbit(active) {
    this.ambientActive = Boolean(active);
    if (!this.ctx || !this.ambientGain) return;
    const now = this.ctx.currentTime;
    const target = this.ambientActive && !this.muted ? 0.018 : 0;
    this.ambientGain.gain.setTargetAtTime(target, now, 0.55);
  }

  setHoverSpeed(speed, active = true) {
    if (!this.ctx || !this.hoverOsc || !this.hoverGain) return;
    const now = this.ctx.currentTime;
    if (!active || this.muted) {
      this.hoverGain.gain.setTargetAtTime(0, now, 0.1);
      return;
    }
    const clamped = Math.min(Math.max(0, speed || 0), 6);
    this.hoverOsc.frequency.setTargetAtTime(78 + clamped * 14, now, 0.08);
    this.hoverGain.gain.setTargetAtTime(0.011 + clamped * 0.004, now, 0.08);
  }

  updateSpatial(camera, robotWorldPos) {
    if (!this.ctx || !camera) return;

    camera.getWorldPosition(CAM_POS);
    camera.getWorldDirection(CAM_FWD);
    camera.getWorldQuaternion(CAM_QUAT);
    CAM_UP.set(0, 1, 0).applyQuaternion(CAM_QUAT).normalize();

    const listener = this.ctx.listener;
    const now = this.ctx.currentTime;
    if (
      listener &&
      Number.isFinite(CAM_POS.x) &&
      Number.isFinite(CAM_FWD.x) &&
      Number.isFinite(CAM_UP.x)
    ) {
      if (listener.positionX) {
        listener.positionX.setTargetAtTime(CAM_POS.x, now, 0.02);
        listener.positionY.setTargetAtTime(CAM_POS.y, now, 0.02);
        listener.positionZ.setTargetAtTime(CAM_POS.z, now, 0.02);
        listener.forwardX.setTargetAtTime(CAM_FWD.x, now, 0.02);
        listener.forwardY.setTargetAtTime(CAM_FWD.y, now, 0.02);
        listener.forwardZ.setTargetAtTime(CAM_FWD.z, now, 0.02);
        listener.upX.setTargetAtTime(CAM_UP.x, now, 0.02);
        listener.upY.setTargetAtTime(CAM_UP.y, now, 0.02);
        listener.upZ.setTargetAtTime(CAM_UP.z, now, 0.02);
      } else if (typeof listener.setPosition === 'function') {
        listener.setPosition(CAM_POS.x, CAM_POS.y, CAM_POS.z);
        if (typeof listener.setOrientation === 'function') {
          listener.setOrientation(
            CAM_FWD.x,
            CAM_FWD.y,
            CAM_FWD.z,
            CAM_UP.x,
            CAM_UP.y,
            CAM_UP.z
          );
        }
      }
    }

    if (robotWorldPos && this.robotPanner && this.robotPanner !== this.masterGain) {
      this._setPannerPosition(this.robotPanner, robotWorldPos.x, robotWorldPos.y, robotWorldPos.z);
    }
  }

  _scheduleHyperspace(durationSec) {
    if (!this.ctx || !this.masterGain || this.muted) return;
    this.stopHyperspace();

    const now = this.ctx.currentTime;
    const trackNode = (src, gainNode, nodesToDisconnect = []) => {
      const entry = { src, gainNode, nodesToDisconnect };
      this.hyperspaceEntries.push(entry);
      src.onended = () => {
        const idx = this.hyperspaceEntries.indexOf(entry);
        if (idx >= 0) this.hyperspaceEntries.splice(idx, 1);
        try {
          src.disconnect();
          gainNode.disconnect();
          for (const n of nodesToDisconnect) n.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      };
    };

    // 1. Sub-bass warp engine sweep
    const sweepOsc = this.ctx.createOscillator();
    const subOsc = this.ctx.createOscillator();
    const filter = this.ctx.createBiquadFilter();
    const sweepGain = this.ctx.createGain();

    sweepOsc.type = 'sawtooth';
    sweepOsc.frequency.setValueAtTime(52, now);
    sweepOsc.frequency.exponentialRampToValueAtTime(310, now + durationSec * 0.48);
    sweepOsc.frequency.exponentialRampToValueAtTime(46, now + durationSec);

    subOsc.type = 'triangle';
    subOsc.frequency.setValueAtTime(42, now);
    subOsc.frequency.exponentialRampToValueAtTime(110, now + durationSec * 0.5);
    subOsc.frequency.exponentialRampToValueAtTime(38, now + durationSec);

    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(170, now);
    filter.frequency.exponentialRampToValueAtTime(1500, now + durationSec * 0.5);
    filter.frequency.exponentialRampToValueAtTime(140, now + durationSec);

    sweepGain.gain.setValueAtTime(0.001, now);
    sweepGain.gain.linearRampToValueAtTime(0.095, now + 0.55);
    sweepGain.gain.setValueAtTime(0.085, now + durationSec * 0.72);
    sweepGain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

    sweepOsc.connect(filter);
    subOsc.connect(filter);
    filter.connect(sweepGain);
    sweepGain.connect(this.masterGain);

    sweepOsc.start(now);
    subOsc.start(now);
    sweepOsc.stop(now + durationSec + 0.05);
    subOsc.stop(now + durationSec + 0.05);
    trackNode(sweepOsc, sweepGain, [filter]);
    trackNode(subOsc, sweepGain, []);

    // 2. Filtered noise hyperspace whoosh
    if (this.noiseBuffer) {
      const noiseSrc = this.ctx.createBufferSource();
      noiseSrc.buffer = this.noiseBuffer;
      noiseSrc.loop = true;

      const band = this.ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.Q.value = 1.6;
      band.frequency.setValueAtTime(240, now);
      band.frequency.exponentialRampToValueAtTime(2200, now + durationSec * 0.48);
      band.frequency.exponentialRampToValueAtTime(280, now + durationSec);

      const noiseGain = this.ctx.createGain();
      noiseGain.gain.setValueAtTime(0.001, now);
      noiseGain.gain.linearRampToValueAtTime(0.085, now + durationSec * 0.45);
      noiseGain.gain.exponentialRampToValueAtTime(0.001, now + durationSec);

      noiseSrc.connect(band);
      band.connect(noiseGain);
      noiseGain.connect(this.masterGain);

      noiseSrc.start(now);
      noiseSrc.stop(now + durationSec + 0.05);
      trackNode(noiseSrc, noiseGain, [band]);
    }

    // 3. Arrival resonant chord near end of warp
    const arrivalTime = now + Math.max(0.1, durationSec - 0.18);
    [220, 330, 440, 660].forEach((freq, idx) => {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, arrivalTime);

      const peak = idx === 3 ? 0.022 : 0.04;
      gain.gain.setValueAtTime(0.001, arrivalTime);
      gain.gain.linearRampToValueAtTime(peak, arrivalTime + 0.08);
      gain.gain.exponentialRampToValueAtTime(0.001, arrivalTime + 1.25);

      osc.connect(gain);
      gain.connect(this.masterGain);
      osc.start(arrivalTime);
      osc.stop(arrivalTime + 1.3);
      trackNode(osc, gain, []);
    });
  }

  playHyperspace(durationSec = 4.2) {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx) return;

    if (this.ctx.state === 'suspended') {
      this.ctx
        .resume()
        .then(() => this._scheduleHyperspace(durationSec))
        .catch(() => {});
      return;
    }
    this._scheduleHyperspace(durationSec);
  }

  stopHyperspace() {
    if (!this.ctx) {
      this.hyperspaceEntries = [];
      return;
    }
    const now = this.ctx.currentTime;
    const entries = this.hyperspaceEntries.slice();
    this.hyperspaceEntries = [];

    for (const entry of entries) {
      try {
        entry.gainNode.gain.cancelScheduledValues(now);
        entry.gainNode.gain.setTargetAtTime(0.0001, now, 0.015);
        entry.src.stop(now + 0.06);
      } catch {
        // Already stopped
      }
    }
  }

  playChirp(type = 'happy') {
    if (this.muted) return;
    this.unlock();
    if (!this.ctx || !this.masterGain) return;

    const presets = {
      happy: { notes: [520, 740, 980], step: 0.065, dur: 0.09, gain: 0.075, bend: 1.12, spatial: true },
      greet: { notes: [440, 660, 880], step: 0.07, dur: 0.1, gain: 0.075, bend: 1.1, spatial: true },
      click: { notes: [760, 960], step: 0.055, dur: 0.07, gain: 0.06, bend: 1.06, spatial: false },
      hover: { notes: [1180], step: 0.02, dur: 0.032, gain: 0.022, bend: 1.04, spatial: false },
      panelOpen: { notes: [392, 587, 784], step: 0.055, dur: 0.14, gain: 0.05, bend: 1.02, spatial: false },
      voiceConfirm: { notes: [660, 990], step: 0.06, dur: 0.095, gain: 0.065, bend: 1.05, spatial: false },
      voiceError: { notes: [390, 285], step: 0.085, dur: 0.11, gain: 0.06, bend: 0.96, spatial: false },
    };

    const preset = presets[type] || presets.happy;
    const targetDest = preset.spatial && this.robotPanner ? this.robotPanner : this.masterGain;
    const now = this.ctx.currentTime;

    preset.notes.forEach((freq, idx) => {
      const start = now + idx * preset.step;
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, freq * preset.bend), start + preset.dur * 0.65);

      gain.gain.setValueAtTime(0.001, start);
      gain.gain.linearRampToValueAtTime(preset.gain, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, start + preset.dur);

      osc.connect(gain);
      gain.connect(targetDest);
      osc.start(start);
      osc.stop(start + preset.dur + 0.015);
      osc.onended = () => {
        try {
          osc.disconnect();
          gain.disconnect();
        } catch {
          // Ignore disconnect errors
        }
      };
    });
  }
}
