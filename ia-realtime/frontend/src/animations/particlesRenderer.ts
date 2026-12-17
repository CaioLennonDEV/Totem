import { DEFAULT_CONFIG, TotemState, UiConfig } from '../types/config';
import { AnimationRenderer } from './types';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  baseSize: number;
  phase: number;
  orbitFactor: number;
  spherePhi: number;
  sphereTheta: number;
  depthScale: number;
  rgb: RgbColor;
}

interface RgbColor {
  r: number;
  g: number;
  b: number;
}

const LOGO_COLORS: RgbColor[] = [
  { r: 247, g: 168, b: 112 },
  { r: 243, g: 112, b: 33 },
  { r: 102, g: 194, b: 154 },
  { r: 0, g: 154, b: 84 },
  { r: 197, g: 224, b: 145 },
  { r: 166, g: 206, b: 57 },
  { r: 104, g: 147, b: 147 },
  { r: 4, g: 92, b: 86 },
];

interface LogoOrb {
  x: number;
  y: number;
  vx: number;
  vy: number;
  tx: number;
  ty: number;
  rgb: RgbColor;
  group: number;
  radius: number;
  phase: number;
  orbitAmp: number;
}

function hexToRgb(hex: string, fallback: RgbColor = { r: 79, g: 140, b: 255 }): RgbColor {
  const clean = hex.trim().replace('#', '');
  if (clean.length === 3) {
    const r = parseInt(clean[0] + clean[0], 16);
    const g = parseInt(clean[1] + clean[1], 16);
    const b = parseInt(clean[2] + clean[2], 16);
    if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
      return { r, g, b };
    }
  } else if (clean.length === 6) {
    const bigint = parseInt(clean, 16);
    if (!Number.isNaN(bigint)) {
      return {
        r: (bigint >> 16) & 255,
        g: (bigint >> 8) & 255,
        b: bigint & 255,
      };
    }
  }
  return { ...fallback };
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

interface HandSample {
  x: number;
  y: number;
}

function buildOrganicHandSamples(sampleCount: number): HandSample[] {
  const size = 256;
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const octx = off.getContext('2d');
  if (!octx) {
    return Array.from({ length: sampleCount }, () => ({ x: 0, y: 0 }));
  }

  octx.save();
  octx.translate(size * 0.52, size * 0.54);
  octx.scale(1.02, 1.02);

  octx.beginPath();
  octx.moveTo(-26, 78);
  octx.bezierCurveTo(-46, 72, -62, 50, -68, 28);
  octx.bezierCurveTo(-86, 16, -98, -2, -90, -14);
  octx.bezierCurveTo(-82, -24, -66, -16, -54, -2);
  octx.bezierCurveTo(-56, -34, -58, -68, -48, -76);
  octx.bezierCurveTo(-38, -82, -32, -68, -30, -34);
  octx.bezierCurveTo(-28, -72, -24, -96, -12, -96);
  octx.bezierCurveTo(-2, -96, 0, -72, -2, -34);
  octx.bezierCurveTo(4, -70, 12, -88, 22, -85);
  octx.bezierCurveTo(32, -82, 28, -58, 22, -26);
  octx.bezierCurveTo(32, -52, 44, -66, 52, -60);
  octx.bezierCurveTo(60, -54, 52, -30, 42, -4);
  octx.bezierCurveTo(46, 28, 36, 66, 12, 78);
  octx.closePath();

  octx.fillStyle = 'rgba(255, 255, 255, 0.55)';
  octx.fill();
  octx.lineWidth = 6;
  octx.strokeStyle = 'rgba(255, 255, 255, 1.0)';
  octx.stroke();
  octx.restore();

  const img = octx.getImageData(0, 0, size, size).data;
  const borderPool: HandSample[] = [];
  const fillPool: HandSample[] = [];

  for (let y = 0; y < size; y += 2) {
    for (let x = 0; x < size; x += 2) {
      const alpha = img[(y * size + x) * 4 + 3];
      if (alpha > 200) {
        borderPool.push({
          x: (x - size * 0.5) / (size * 0.42),
          y: (y - size * 0.5) / (size * 0.42),
        });
      } else if (alpha > 80) {
        fillPool.push({
          x: (x - size * 0.5) / (size * 0.42),
          y: (y - size * 0.5) / (size * 0.42),
        });
      }
    }
  }

  const shuffle = (arr: HandSample[]): HandSample[] => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [arr[i], arr[j]] = [arr[j], arr[i]];
    }
    return arr;
  };
  shuffle(borderPool);
  shuffle(fillPool);

  const results: HandSample[] = [];
  for (let i = 0; i < sampleCount; i++) {
    const useBorder = i < sampleCount * 0.65 && borderPool.length > 0;
    const pool = useBorder ? borderPool : fillPool.length > 0 ? fillPool : borderPool;
    const pt = pool[i % Math.max(1, pool.length)] ?? { x: 0, y: 0 };
    results.push({
      x: pt.x + (Math.random() - 0.5) * 0.02,
      y: pt.y + (Math.random() - 0.5) * 0.02,
    });
  }
  return results;
}

function drawRibbonSegment(
  ctx: CanvasRenderingContext2D,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  thickness: number,
  color: string
): void {
  ctx.save();
  ctx.strokeStyle = color;
  ctx.lineWidth = thickness;
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

function buildLogoSamples(totalOrbs = 640): Array<{ tx: number; ty: number; rgb: RgbColor; group: number }> {
  const size = 512;
  const off = document.createElement('canvas');
  off.width = size;
  off.height = size;
  const octx = off.getContext('2d');
  if (!octx) return [];

  const segments: Array<{ x1: number; y1: number; x2: number; y2: number; w: number; rgb: RgbColor; group: number }> = [
    { x1: 215, y1: 35, x2: 315, y2: 175, w: 54, rgb: LOGO_COLORS[0], group: 0 },
    { x1: 355, y1: 62, x2: 318, y2: 176, w: 54, rgb: LOGO_COLORS[1], group: 1 },
    { x1: 465, y1: 158, x2: 382, y2: 215, w: 46, rgb: LOGO_COLORS[2], group: 2 },
    { x1: 382, y1: 218, x2: 482, y2: 282, w: 46, rgb: LOGO_COLORS[3], group: 3 },
    { x1: 336, y1: 295, x2: 416, y2: 412, w: 56, rgb: LOGO_COLORS[4], group: 4 },
    { x1: 332, y1: 295, x2: 264, y2: 482, w: 58, rgb: LOGO_COLORS[5], group: 5 },
    { x1: 68, y1: 385, x2: 245, y2: 262, w: 62, rgb: LOGO_COLORS[6], group: 6 },
    { x1: 35, y1: 148, x2: 248, y2: 256, w: 64, rgb: LOGO_COLORS[7], group: 7 },
  ];

  octx.clearRect(0, 0, size, size);
  segments.forEach((seg, idx) => {
    drawRibbonSegment(octx, seg.x1, seg.y1, seg.x2, seg.y2, seg.w, `rgb(${idx + 1}, 128, 128)`);
  });

  const img = octx.getImageData(0, 0, size, size).data;
  const pools: Array<Array<{ x: number; y: number; rgb: RgbColor; group: number }>> = Array.from(
    { length: 8 },
    () => []
  );

  for (let y = 0; y < size; y += 3) {
    for (let x = 0; x < size; x += 3) {
      const i = (y * size + x) * 4;
      const alpha = img[i + 3];
      const segIdx = img[i] - 1;
      if (alpha > 200 && segIdx >= 0 && segIdx < 8) {
        pools[segIdx].push({
          x: (x - size * 0.5) / (size * 0.46),
          y: (y - size * 0.5) / (size * 0.46),
          rgb: segments[segIdx].rgb,
          group: segIdx,
        });
      }
    }
  }

  for (const pool of pools) {
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
  }

  const totalPixels = pools.reduce((acc, p) => acc + p.length, 0) || 1;
  const samples: Array<{ tx: number; ty: number; rgb: RgbColor; group: number }> = [];

  for (const pool of pools) {
    if (pool.length === 0) continue;
    const countForSeg = Math.max(18, Math.round((pool.length / totalPixels) * totalOrbs));
    for (let i = 0; i < countForSeg; i++) {
      const pt = pool[i % pool.length];
      samples.push({
        tx: pt.x + (Math.random() - 0.5) * 0.015,
        ty: pt.y + (Math.random() - 0.5) * 0.015,
        rgb: pt.rgb,
        group: pt.group,
      });
    }
  }

  for (let i = samples.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [samples[i], samples[j]] = [samples[j], samples[i]];
  }

  return samples;
}

export class ParticlesRenderer implements AnimationRenderer {
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private config: UiConfig = structuredClone(DEFAULT_CONFIG.ui);
  private state: TotemState = 'idle';

  private particles: Particle[] = [];
  private width = 0;
  private height = 0;

  private currentRgb: RgbColor = hexToRgb(DEFAULT_CONFIG.ui.particles.colors.idle);
  private targetRgb: RgbColor = { ...this.currentRgb };

  private smoothedEnergy = 0;
  private pointerX = 0;
  private pointerY = 0;
  private pointerActive = false;
  private angleOffset = 0;
  private globeMorph = 0; // 0 = fluxo livre, 1 = formato de globo 3D
  private rafId: number | null = null;
  private layoutSide: 'center' | 'left' = 'center';
  private currentCenterRatio = 0.5;
  private isCompact = false;
  private compactMorph = 0;
  private waveUntil = 0;
  private waveSide: 'center' | 'left' = 'center';
  private handSamples: HandSample[] = [];
  private logoOrbs: LogoOrb[] = [];
  private logoTargetCount = 0;
  private logoMorph = 0;
  private logoColorMix = 0;
  private logoTime = 0;
  private lastLogoFrameTime = 0;
  private scatterBoostUntil = 0;
  private thinkingWaveMix = 0;

  init(canvas: HTMLCanvasElement, config: UiConfig): void {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.updateConfig(config);
    this.currentRgb = { ...this.targetRgb };
    this.resize(window.innerWidth, window.innerHeight);
    this.syncParticleCount();
    this.ensureLogoOrbs();
  }

  resize(width: number, height: number): void {
    if (!this.canvas || !this.ctx) {
      return;
    }
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.width = Math.max(1, width);
    this.height = Math.max(1, height);
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  setState(state: TotemState): void {
    const wasSpeaking = this.state === 'speaking';
    const wasActiveLogo = wasSpeaking || this.state === 'thinking';
    const isActiveLogo = state === 'speaking' || state === 'thinking';
    this.state = state;
    this.refreshTargetColor();
    if (!wasActiveLogo && isActiveLogo) {
      this.logoMorph = 0;
      this.logoColorMix = 0;
      this.ensureLogoOrbs();
      this.scatterLogoOrbs();
    } else if (wasActiveLogo && !isActiveLogo && this.logoOrbs.length > 0) {
      this.disperseToParticles(wasSpeaking);
    }
  }

  setLayoutSide(side: 'center' | 'left'): void {
    this.layoutSide = side;
  }

  setCompact(compact: boolean): void {
    this.isCompact = compact;
  }

  triggerWave(durationMs = 5500, side: 'center' | 'left' = 'center'): void {
    if (this.handSamples.length !== Math.max(260, this.particles.length)) {
      this.handSamples = buildOrganicHandSamples(Math.max(260, this.particles.length));
    }
    this.waveSide = side;
    this.waveUntil = performance.now() + durationMs;
  }

  setAudioLevel(level: number, _bands?: Uint8Array): void {
    this.smoothedEnergy = clamp(level, 0, 1);
  }

  setPointer(x: number, y: number, active: boolean): void {
    this.pointerX = x;
    this.pointerY = y;
    this.pointerActive = active;
  }

  updateConfig(config: UiConfig): void {
    this.config = structuredClone(config);
    this.refreshTargetColor();
    if (this.width > 0 && this.height > 0) {
      this.syncParticleCount();
    }
  }

  start(): void {
    if (this.rafId !== null) {
      return;
    }
    const tick = (now: number): void => {
      this.updateAndDraw(now);
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  destroy(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.particles = [];
    this.logoOrbs = [];
    this.ctx = null;
    this.canvas = null;
  }

  private refreshTargetColor(): void {
    const colors = this.config.particles.colors;
    const hex = colors[this.state] ?? colors.idle;
    this.targetRgb = hexToRgb(hex);
  }

  private ensureLogoOrbs(): void {
    const desiredCount = clamp(Math.round(this.config.particles.count), 10, 500);
    if (this.logoOrbs.length > 0 && this.logoTargetCount === desiredCount) return;
    this.logoTargetCount = desiredCount;
    const samples = buildLogoSamples(desiredCount);
    const w = this.width || window.innerWidth;
    const h = this.height || window.innerHeight;
    const cx = w * this.currentCenterRatio;
    const cy = h * 0.5;
    const prevOrbs = this.logoOrbs;
    this.logoOrbs = samples.map((s, idx) => {
      const prev = prevOrbs.length > 0 ? prevOrbs[idx % prevOrbs.length] : null;
      const angle = Math.random() * Math.PI * 2;
      const dist = 140 + Math.random() * 280;
      return {
        x: prev ? prev.x : cx + Math.cos(angle) * dist,
        y: prev ? prev.y : cy + Math.sin(angle) * dist,
        vx: prev ? prev.vx : 0,
        vy: prev ? prev.vy : 0,
        tx: s.tx,
        ty: s.ty,
        rgb: s.rgb,
        group: s.group,
        radius: 1.8 + Math.random() * 2.1,
        phase: Math.random() * Math.PI * 2,
        orbitAmp: 1.2 + Math.random() * 2.2,
      };
    });
  }

  private scatterLogoOrbs(): void {
    const cx = (this.width || window.innerWidth) * this.currentCenterRatio;
    const cy = (this.height || window.innerHeight) * 0.5;
    for (let i = 0; i < this.logoOrbs.length; i++) {
      const o = this.logoOrbs[i];
      if (this.particles.length > 0) {
        const src = this.particles[i % this.particles.length];
        o.x = src.x + (i >= this.particles.length ? (Math.random() - 0.5) * 8 : 0);
        o.y = src.y + (i >= this.particles.length ? (Math.random() - 0.5) * 8 : 0);
        o.vx = src.vx * 0.4;
        o.vy = src.vy * 0.4;
      } else {
        const angle = Math.random() * Math.PI * 2;
        const dist = 120 + Math.random() * 260;
        o.x = cx + Math.cos(angle) * dist;
        o.y = cy + Math.sin(angle) * dist;
        o.vx = 0;
        o.vy = 0;
      }
    }
  }

  private disperseToParticles(withBurst = false): void {
    const cx = (this.width || window.innerWidth) * this.currentCenterRatio;
    const cy = (this.height || window.innerHeight) * 0.5;
    const step = Math.max(1, Math.floor(this.logoOrbs.length / Math.max(1, this.particles.length)));
    for (let i = 0; i < this.particles.length; i++) {
      const o = this.logoOrbs[(i * step) % this.logoOrbs.length];
      const p = this.particles[i];
      p.x = o.x;
      p.y = o.y;
      if (withBurst) {
        const dx = o.x - cx;
        const dy = o.y - cy;
        const dist = Math.hypot(dx, dy) || 1;
        const speed = 1.6 + Math.random() * 1.4;
        p.vx = (dx / dist) * speed + (Math.random() - 0.5) * 0.9;
        p.vy = (dy / dist) * speed + (Math.random() - 0.5) * 0.9;
      } else {
        p.vx = o.vx * 0.4 + (Math.random() - 0.5) * 0.8;
        p.vy = o.vy * 0.4 + (Math.random() - 0.5) * 0.8;
      }
      p.rgb = o.rgb;
    }
    if (withBurst) {
      this.scatterBoostUntil = performance.now() + 300;
    }
  }

  private drawLogoFormation(
    ctx: CanvasRenderingContext2D,
    time: number,
    cx: number,
    cy: number,
    isSpeaking: boolean
  ): void {
    this.ensureLogoOrbs();
    const dt = this.lastLogoFrameTime > 0 ? Math.min(50, Math.max(0, time - this.lastLogoFrameTime)) : 16.67;
    this.lastLogoFrameTime = time;
    const speedMult = Math.max(0.1, this.config.particles.base_speed / 0.6);
    this.logoTime += dt * speedMult;
    const t = this.logoTime;

    const targetMorph = isSpeaking ? 1 : 0.92;
    this.logoMorph += (targetMorph - this.logoMorph) * (isSpeaking ? 0.055 : 0.042);
    this.logoColorMix = 1;
    this.thinkingWaveMix += ((isSpeaking ? 0 : 1) - this.thinkingWaveMix) * 0.08;

    const morph = this.logoMorph;
    const colorMix = this.logoColorMix;
    const waveMix = this.thinkingWaveMix;
    const waveX = -1.35 + ((t * 0.0012) % 1) * 2.7;
    const energy = this.smoothedEnergy;
    const voiceReactivity = this.config.particles.voice_reactivity;
    const isPortrait = this.height > this.width;
    const baseScale = Math.min(this.width, this.height) * (isPortrait ? 0.27 : 0.25);
    const compactScale = 1 - 0.28 * this.compactMorph;
    const speakPulseScale = Math.min(
      0.16,
      isSpeaking ? energy * voiceReactivity * 0.08 : energy * voiceReactivity * 0.05
    );
    const logoScale = baseScale * compactScale * (0.98 + colorMix * 0.02 + speakPulseScale);

    // Pulso radial central atrás da logo (intensificado pela voz no estado speaking)
    const logoGlowRadius = Math.max(
      1,
      baseScale * (1.25 + (isSpeaking ? energy * 0.55 : 0.12 + 0.06 * Math.sin(t * 0.0025)))
    );
    const logoGlowAlpha = isSpeaking
      ? Math.min(0.32, 0.05 + energy * 0.24)
      : 0.05 + 0.025 * Math.sin(t * 0.0025);
    const logoGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, logoGlowRadius);
    logoGrad.addColorStop(
      0,
      `rgba(${Math.round(this.currentRgb.r)}, ${Math.round(this.currentRgb.g)}, ${Math.round(this.currentRgb.b)}, ${logoGlowAlpha.toFixed(3)})`
    );
    logoGrad.addColorStop(1, 'rgba(5, 7, 13, 0)');
    ctx.fillStyle = logoGrad;
    ctx.fillRect(0, 0, this.width, this.height);

    // Movimento contínuo entre thinking e speaking (sem troca de fase/pulo)
    const swayAngle =
      Math.sin(t * 0.0015) * (0.05 + waveMix * 0.032) +
      Math.cos(t * 0.0023) * waveMix * 0.022 +
      Math.sin(t * 0.0024) * energy * 0.03;
    const cosA = Math.cos(swayAngle);
    const sinA = Math.sin(swayAngle);
    const floatCx = cx + Math.sin(t * (0.0012 + waveMix * 0.0004)) * (4 + waveMix * 2);
    const floatCy = cy + Math.cos(t * (0.0015 + waveMix * 0.0004)) * (5 + waveMix * 2);
    const cfgLink = this.config.particles.link_distance;
    const linkDistance = cfgLink > 0 ? cfgLink * 0.65 : 0;
    const linkDistSq = linkDistance * linkDistance;

    for (let i = 0; i < this.logoOrbs.length; i++) {
      const o = this.logoOrbs[i];
      const distNorm = Math.hypot(o.tx, o.ty);
      const swirlAngle =
        waveMix > 0.01
          ? waveMix * (0.032 * Math.sin(t * 0.0028 + distNorm * 2.2) + 0.018 * Math.cos(t * 0.0019 + o.group * 0.7))
          : 0;
      const cosSwirl = swirlAngle !== 0 ? Math.cos(swirlAngle) : 1;
      const sinSwirl = swirlAngle !== 0 ? Math.sin(swirlAngle) : 0;
      const sx = o.tx * cosSwirl - o.ty * sinSwirl;
      const sy = o.tx * sinSwirl + o.ty * cosSwirl;
      const rx = sx * cosA - sy * sinA;
      const ry = sx * sinA + sy * cosA;

      const distWave = Math.abs(o.tx - waveX);
      const rawGray = waveMix > 0.01 ? Math.max(0, 1 - distWave / 0.48) : 0;
      const grayWave = rawGray * rawGray * (3 - 2 * rawGray) * waveMix;

      const groupWave = Math.sin(t * (0.0024 + waveMix * 0.0008) + o.group * 0.75) * (0.015 + energy * 0.02);
      const voiceRipple = isSpeaking
        ? (Math.sin(distNorm * 5.2 - t * 0.0072) * 0.048 + Math.cos(distNorm * 2.5 - t * 0.004) * 0.02) *
          energy *
          voiceReactivity
        : 0;
      const scaleMult = 1 + groupWave + voiceRipple + grayWave * 0.035;

      const amp = o.orbitAmp * (0.8 + waveMix * 0.45) + energy * voiceReactivity * (isSpeaking ? 2.2 : 1.8);
      const microFreq = 0.002 + waveMix * 0.0007;
      const microFloatX = Math.cos(t * microFreq + o.phase) * amp;
      const microFloatY = Math.sin(t * (microFreq + 0.0003) + o.phase) * amp;

      const targetX = floatCx + rx * logoScale * scaleMult + microFloatX;
      const targetY = floatCy + ry * logoScale * scaleMult + microFloatY;

      // Interpolação exponencial sem overshoot (evita qualquer pulo/rebote ao convergir)
      const ease = Math.min(0.28, (0.045 + morph * 0.095) * (0.65 + speedMult * 0.35));
      const dx = (targetX - o.x) * ease;
      const dy = (targetY - o.y) * ease;
      o.x += dx;
      o.y += dy;
      o.vx = dx;
      o.vy = dy;
    }

    const baseParticleCount = this.particles.length;
    const tFade = Math.min(1, morph * 1.15);
    const extraOrbFade = tFade * tFade * (3 - 2 * tFade);

    if (linkDistance > 0) {
      ctx.lineWidth = 0.8 + energy * (isSpeaking ? 0.9 : 0.5);
      for (let i = 0; i < this.logoOrbs.length; i++) {
        const o1 = this.logoOrbs[i];
        const v1 = i < baseParticleCount ? 1 : extraOrbFade;
        for (let j = i + 1; j < this.logoOrbs.length; j++) {
          const o2 = this.logoOrbs[j];
          const dx = o1.x - o2.x;
          const dy = o1.y - o2.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < linkDistSq) {
            const v2 = j < baseParticleCount ? 1 : extraOrbFade;
            const sameGroup = o1.group === o2.group;
            const speakGlowBoost = isSpeaking ? energy * (sameGroup ? 0.36 : 0.2) : energy * (sameGroup ? 0.2 : 0.1);
            const baseAlpha = (sameGroup ? 0.28 : 0.1) + speakGlowBoost;
            const alpha = Math.min(0.85, (1 - Math.sqrt(distSq) / linkDistance) * baseAlpha * Math.min(v1, v2));
            const rawLineWave = waveMix > 0.01 ? Math.max(0, 1 - Math.abs(o1.tx - waveX) / 0.48) : 0;
            const lineGray = rawLineWave * rawLineWave * (3 - 2 * rawLineWave) * waveMix * 0.9;
            const rBase = this.currentRgb.r + (o1.rgb.r - this.currentRgb.r) * colorMix;
            const gBase = this.currentRgb.g + (o1.rgb.g - this.currentRgb.g) * colorMix;
            const bBase = this.currentRgb.b + (o1.rgb.b - this.currentRgb.b) * colorMix;
            const grayL = Math.min(215, Math.round((0.299 * rBase + 0.587 * gBase + 0.114 * bBase) * 0.65 + 95));
            const speakBrightness = isSpeaking ? energy * (0.18 + 0.12 * Math.sin(t * 0.008 + o1.phase)) : 0;
            const r = Math.min(255, Math.round(rBase + (grayL - rBase) * lineGray + (255 - rBase) * speakBrightness));
            const g = Math.min(255, Math.round(gBase + (grayL - gBase) * lineGray + (255 - gBase) * speakBrightness));
            const b = Math.min(255, Math.round(bBase + (grayL - bBase) * lineGray + (255 - bBase) * speakBrightness));
            ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
            ctx.beginPath();
            ctx.moveTo(o1.x, o1.y);
            ctx.lineTo(o2.x, o2.y);
            ctx.stroke();
          }
        }
      }
    }

    for (let i = 0; i < this.logoOrbs.length; i++) {
      const o = this.logoOrbs[i];
      const rawOrbWave = waveMix > 0.01 ? Math.max(0, 1 - Math.abs(o.tx - waveX) / 0.48) : 0;
      const orbGray = rawOrbWave * rawOrbWave * (3 - 2 * rawOrbWave) * waveMix * 0.9;
      const rBase = this.currentRgb.r + (o.rgb.r - this.currentRgb.r) * colorMix;
      const gBase = this.currentRgb.g + (o.rgb.g - this.currentRgb.g) * colorMix;
      const bBase = this.currentRgb.b + (o.rgb.b - this.currentRgb.b) * colorMix;
      const grayVal = Math.min(220, Math.round((0.299 * rBase + 0.587 * gBase + 0.114 * bBase) * 0.65 + 100));
      const r = Math.round(rBase + (grayVal - rBase) * orbGray);
      const g = Math.round(gBase + (grayVal - gBase) * orbGray);
      const b = Math.round(bBase + (grayVal - bBase) * orbGray);
      const thinkShimmer = waveMix * (0.05 + 0.06 * Math.sin(t * 0.0055 + o.phase));
      const pulse =
        1 +
        0.12 * Math.sin(t * 0.0035 + o.phase) +
        (isSpeaking ? energy * voiceReactivity * 0.32 : orbGray * 0.14 + thinkShimmer);
      const rad = o.radius * pulse * (0.82 + colorMix * 0.18);
      const orbVis = i < baseParticleCount ? 1 : extraOrbFade;
      const coreAlpha = Math.min(1, (0.72 + colorMix * 0.22 + (isSpeaking ? energy * 0.08 : 0)) * orbVis);
      const haloAlpha =
        Math.min(
          0.48,
          0.03 + colorMix * (0.14 + energy * (isSpeaking ? 0.28 : 0.16) + thinkShimmer * 0.45)
        ) * orbVis;
      const boost = Math.round(20 * colorMix + (isSpeaking ? energy * 24 : 0));
      const haloBoost = Math.round(35 * colorMix + (isSpeaking ? energy * 30 : 0));
      const haloRadiusScale = 2.2 + (isSpeaking ? energy * 0.45 : thinkShimmer * 1.1);

      if (haloAlpha > 0.01) {
        ctx.beginPath();
        ctx.arc(o.x, o.y, rad * haloRadiusScale, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${Math.min(255, r + haloBoost)}, ${Math.min(255, g + haloBoost)}, ${Math.min(255, b + haloBoost)}, ${haloAlpha.toFixed(3)})`;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(o.x, o.y, rad, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${Math.min(255, r + boost)}, ${Math.min(255, g + boost)}, ${Math.min(255, b + boost)}, ${coreAlpha.toFixed(3)})`;
      ctx.fill();
    }
  }

  private createParticle(index = 0, total = 140): Particle {
    const sizeRange = Math.max(0.1, this.config.particles.size_max - this.config.particles.size_min);
    // Distribuição uniforme na superfície de uma esfera (Fibonacci Sphere)
    const phi = Math.acos(1 - 2 * ((index + 0.5) / Math.max(1, total)));
    const theta = Math.PI * (1 + Math.sqrt(5)) * index;

    return {
      x: Math.random() * (this.width || window.innerWidth),
      y: Math.random() * (this.height || window.innerHeight),
      vx: (Math.random() - 0.5) * 2,
      vy: (Math.random() - 0.5) * 2,
      baseSize: Math.max(0.5, this.config.particles.size_min) + Math.random() * sizeRange,
      phase: Math.random() * Math.PI * 2,
      orbitFactor: 0.4 + Math.random() * 0.8,
      spherePhi: phi,
      sphereTheta: theta,
      depthScale: 1,
      rgb: LOGO_COLORS[index % LOGO_COLORS.length],
    };
  }

  private syncParticleCount(): void {
    const target = clamp(Math.round(this.config.particles.count), 10, 500);
    while (this.particles.length < target) {
      this.particles.push(this.createParticle(this.particles.length, target));
    }
    if (this.particles.length > target) {
      this.particles.length = target;
    }
    // Recalcula coordenadas da esfera Fibonacci para manter o globo simétrico
    const total = this.particles.length;
    for (let i = 0; i < total; i++) {
      this.particles[i].spherePhi = Math.acos(1 - 2 * ((i + 0.5) / total));
      this.particles[i].sphereTheta = Math.PI * (1 + Math.sqrt(5)) * i;
    }
    this.ensureLogoOrbs();
  }

  private updateAndDraw(time: number): void {
    const ctx = this.ctx;
    if (!ctx) {
      return;
    }

    if (performance.now() < this.waveUntil) {
      this.drawWaveHand(ctx, time);
      return;
    }

    // Interpola suavemente a cor atual para a cor do estado
    this.currentRgb.r += (this.targetRgb.r - this.currentRgb.r) * 0.06;
    this.currentRgb.g += (this.targetRgb.g - this.currentRgb.g) * 0.06;
    this.currentRgb.b += (this.targetRgb.b - this.currentRgb.b) * 0.06;

    const r = Math.round(this.currentRgb.r);
    const g = Math.round(this.currentRgb.g);
    const b = Math.round(this.currentRgb.b);

    ctx.clearRect(-2, -2, this.width + 4, this.height + 4);

    const targetRatio = this.layoutSide === 'left' && this.width >= 768 ? 0.27 : 0.5;
    this.currentCenterRatio += (targetRatio - this.currentCenterRatio) * 0.08;
    this.compactMorph += ((this.isCompact ? 1 : 0) - this.compactMorph) * 0.08;
    const cx = this.width * this.currentCenterRatio;
    const cy = this.height / 2 - this.height * 0.07 * this.compactMorph;

    if (this.state === 'speaking' || this.state === 'thinking') {
      this.drawLogoFormation(ctx, time, cx, cy, this.state === 'speaking');
      return;
    }
    const energy = this.smoothedEnergy;
    const {
      base_speed: baseSpeed,
      voice_reactivity: voiceReactivity,
      link_distance: linkDist,
    } = this.config.particles;

    const isListening = this.state === 'listening';

    // Halo central sutil que pulsa com a voz (e respira atentamente em listening)
    const listenBreathe = isListening ? 0.025 * Math.sin(time * 0.004) : 0;
    const haloRadius = Math.max(1, Math.min(this.width, this.height) * (0.22 + energy * 0.25 + listenBreathe));
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, haloRadius);
    grad.addColorStop(0, `rgba(${r}, ${g}, ${b}, ${0.08 + (isListening ? 0.04 : 0) + energy * 0.18})`);
    grad.addColorStop(1, 'rgba(5, 7, 13, 0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, this.width, this.height);

    // Multiplicador de velocidade conforme estado + energia vocal + burst pós-speaking (0.3s)
    const nowMs = performance.now();
    const scatterBoost =
      nowMs < this.scatterBoostUntil ? (this.scatterBoostUntil - nowMs) / 300 : 0;
    const stateSpeedMult = isListening ? 1.35 : 1.0;

    const voiceBoost = 1 + energy * voiceReactivity * 1.6;
    const speed = baseSpeed * stateSpeedMult * voiceBoost * (1 + scatterBoost * 2.0);
    this.angleOffset += 0.012 * stateSpeedMult;

    // Retorna suavemente para o fluxo livre fora do estado speaking/thinking
    this.globeMorph += (0 - this.globeMorph) * 0.065;

    const isPortrait = this.height > this.width;
    const baseGlobeRadius = Math.min(this.width, this.height) * (isPortrait ? 0.34 : 0.24);
    const compactScale = 1 - 0.28 * this.compactMorph;
    const dynamicGlobeRadius = baseGlobeRadius * compactScale * (1 + energy * voiceReactivity * 0.14);

    const linkDistSq = linkDist * linkDist;

    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];

      if (isListening) {
        const dx = cx - p.x;
        const dy = cy - p.y;
        const dist = Math.hypot(dx, dy) || 1;
        const tangX = -dy / dist;
        const tangY = dx / dist;
        const radialNorm = Math.min(1.5, dist / Math.max(80, baseGlobeRadius));
        const inwardPull = dist > baseGlobeRadius * 0.42 ? 0.022 * radialNorm : -0.012;
        p.vx += (tangX * 0.068 + (dx / dist) * inwardPull) * p.orbitFactor;
        p.vy += (tangY * 0.068 + (dy / dist) * inwardPull) * p.orbitFactor;
        p.vx *= 0.96;
        p.vy *= 0.96;
      } else {
        const turbulence = energy * voiceReactivity * 0.12;
        p.vx += Math.cos(time * 0.002 + p.phase) * 0.015 + (Math.random() - 0.5) * turbulence;
        p.vy += Math.sin(time * 0.002 + p.phase) * 0.015 + (Math.random() - 0.5) * turbulence;

        const maxVel = 2.2 + scatterBoost * 2.5;
        const vel = Math.hypot(p.vx, p.vy);
        if (vel > maxVel) {
          p.vx = (p.vx / vel) * maxVel;
          p.vy = (p.vy / vel) * maxVel;
        }
      }

      p.x += p.vx * speed;
      p.y += p.vy * speed;

      if (this.pointerActive) {
        const dx = p.x - this.pointerX;
        const dy = p.y - this.pointerY;
        const distSq = dx * dx + dy * dy;
        const radius = 150;
        if (distSq > 1 && distSq < radius * radius) {
          const dist = Math.sqrt(distSq);
          const force = ((radius - dist) / radius) * 6.5;
          p.x += (dx / dist) * force;
          p.y += (dy / dist) * force;
        }
      }

      // Wrap-around suave nas bordas da tela
      const margin = 20;
      if (p.x < -margin) p.x = this.width + margin;
      if (p.x > this.width + margin) p.x = -margin;
      if (p.y < -margin) p.y = this.height + margin;
      if (p.y > this.height + margin) p.y = -margin;

      // Calcula posição projetada na superfície do Globo 3D giratório
      const rotY = p.sphereTheta + this.angleOffset * 1.4;
      const tiltX = 0.28;
      const waveRipple = 1 + Math.sin(p.spherePhi * 6 + time * 0.01) * energy * 0.14;
      const rSphere = dynamicGlobeRadius * waveRipple;

      const sx = rSphere * Math.sin(p.spherePhi) * Math.cos(rotY);
      const syRaw = rSphere * Math.cos(p.spherePhi);
      const szRaw = rSphere * Math.sin(p.spherePhi) * Math.sin(rotY);

      const sy = syRaw * Math.cos(tiltX) - szRaw * Math.sin(tiltX);
      const sz = syRaw * Math.sin(tiltX) + szRaw * Math.cos(tiltX);

      const fov = 520;
      const perspective = fov / Math.max(40, fov - sz);
      const globeX = cx + sx * perspective;
      const globeY = cy + sy * perspective;

      if (this.globeMorph > 0.01) {
        p.x += (globeX - p.x) * (0.14 * this.globeMorph);
        p.y += (globeY - p.y) * (0.14 * this.globeMorph);
        p.depthScale = 1 + (perspective - 1) * this.globeMorph;
      } else {
        p.depthScale = 1;
      }
    }

    // Desenha conexões e partículas
    for (let i = 0; i < this.particles.length; i++) {
      const p = this.particles[i];
      const distCenter = isListening ? Math.hypot(p.x - cx, p.y - cy) : 0;
      const listenShimmer = isListening
        ? 0.5 + 0.5 * Math.sin(distCenter * 0.032 + time * 0.0055 + p.phase * 0.5)
        : 0;

      if (linkDist > 0) {
        for (let j = i + 1; j < this.particles.length; j++) {
          const p2 = this.particles[j];
          const dx = p.x - p2.x;
          const dy = p.y - p2.y;
          const dSq = dx * dx + dy * dy;
          if (dSq < linkDistSq) {
            const depthFade = Math.min(1, Math.max(0.25, (p.depthScale + p2.depthScale) * 0.5));
            const alpha =
              (1 - Math.sqrt(dSq) / linkDist) *
              (0.22 + energy * 0.25 + listenShimmer * 0.08) *
              depthFade;
            ctx.strokeStyle = `rgba(${p.rgb.r}, ${p.rgb.g}, ${p.rgb.b}, ${alpha.toFixed(3)})`;
            ctx.lineWidth = 0.8 + energy * 0.6;
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(p2.x, p2.y);
            ctx.stroke();
          }
        }
      }

      const pulse = 1 + energy * voiceReactivity * 0.42 + listenShimmer * 0.2;
      const radius = Math.max(0.6, p.baseSize * pulse * p.depthScale);
      const depthAlpha = Math.min(1, Math.max(0.22, (0.72 + energy * 0.28 + listenShimmer * 0.12) * p.depthScale));

      if (isListening) {
        const haloAlpha = Math.min(0.28, (0.05 + listenShimmer * 0.1 + energy * 0.12) * p.depthScale);
        ctx.beginPath();
        ctx.arc(p.x, p.y, radius * 2.1, 0, Math.PI * 2);
        ctx.fillStyle = `rgba(${p.rgb.r}, ${p.rgb.g}, ${p.rgb.b}, ${haloAlpha.toFixed(3)})`;
        ctx.fill();
      }

      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${p.rgb.r}, ${p.rgb.g}, ${p.rgb.b}, ${depthAlpha.toFixed(3)})`;
      ctx.fill();
    }
  }

  private drawWaveHand(ctx: CanvasRenderingContext2D, time: number): void {
    const r = 251;
    const g = 191;
    const b = 36;
    this.currentRgb.r += (r - this.currentRgb.r) * 0.1;
    this.currentRgb.g += (g - this.currentRgb.g) * 0.1;
    this.currentRgb.b += (b - this.currentRgb.b) * 0.1;

    ctx.clearRect(-2, -2, this.width + 4, this.height + 4);

    const cx = this.waveSide === 'left' && this.width >= 768 ? this.width * 0.27 : this.width * 0.5;
    const cy = this.height * 0.5;
    const handScale = Math.min(this.width, this.height) * 0.32;
    const pivotY = 0.72;

    const glowRadius = Math.min(this.width, this.height) * 0.34;
    const gradient = ctx.createRadialGradient(cx, cy, 0, cx, cy, glowRadius);
    gradient.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.12)`);
    gradient.addColorStop(1, 'rgba(5, 7, 13, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, this.width, this.height);

    const count = this.particles.length;
    for (let i = 0; i < count; i++) {
      const p = this.particles[i];
      const hp = this.handSamples[i % this.handSamples.length] ?? { x: 0, y: 0 };
      const hx = hp.x;
      const hy = hp.y - pivotY;

      const heightFactor = Math.max(0, Math.min(1.6, -hy));
      const phaseLag = heightFactor * 0.55;
      const localAngle = Math.sin(time * 0.0068 - phaseLag) * (0.34 + heightFactor * 0.1) + 0.08;
      const cosW = Math.cos(localAngle);
      const sinW = Math.sin(localAngle);

      const rx = hx * cosW - hy * sinW;
      const ry = hx * sinW + hy * cosW + pivotY;
      const breathe = 1 + Math.sin(time * 0.004 + p.phase) * 0.015;

      const targetX = cx + rx * handScale * breathe;
      const targetY = cy + ry * handScale * breathe;

      p.x += (targetX - p.x) * 0.18;
      p.y += (targetY - p.y) * 0.18;
    }

    const linkDist = 45;
    const linkDistSq = linkDist * linkDist;
    ctx.lineWidth = 0.8;
    for (let i = 0; i < count; i++) {
      const p1 = this.particles[i];
      for (let j = i + 1; j < count; j++) {
        const p2 = this.particles[j];
        const dx = p1.x - p2.x;
        const dy = p1.y - p2.y;
        const distSq = dx * dx + dy * dy;
        if (distSq < linkDistSq) {
          const alpha = (1 - Math.sqrt(distSq) / linkDist) * 0.22;
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
          ctx.beginPath();
          ctx.moveTo(p1.x, p1.y);
          ctx.lineTo(p2.x, p2.y);
          ctx.stroke();
        }
      }
    }

    for (let i = 0; i < count; i++) {
      const p = this.particles[i];
      const pulse = 1 + 0.15 * Math.sin(time * 0.008 + p.phase);
      const radius = Math.max(1.2, p.baseSize * 0.85 * pulse);

      ctx.beginPath();
      ctx.arc(p.x, p.y, radius, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.88)`;
      ctx.fill();

      ctx.beginPath();
      ctx.arc(p.x, p.y, radius * 2.1, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(${r}, ${g}, ${b}, 0.14)`;
      ctx.fill();
    }
  }
}

export function createAnimationRenderer(_mode: string): AnimationRenderer {
  return new ParticlesRenderer();
}
