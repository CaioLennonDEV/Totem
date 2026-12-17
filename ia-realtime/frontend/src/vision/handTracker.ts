export interface HandTrackerCallbacks {
  onHandMove: (x: number, y: number, isPinching: boolean) => void;
  onHandLost: () => void;
  onStatus?: (msg: string) => void;
  onError?: (msg: string) => void;
}

interface NormalizedLandmark {
  x: number;
  y: number;
  z: number;
}

interface HandLandmarkerResult {
  landmarks?: NormalizedLandmark[][];
}

interface HandLandmarkerLike {
  detectForVideo(video: HTMLVideoElement, timestampMs: number): HandLandmarkerResult;
  close?: () => void;
}

export class HandTracker {
  private callbacks: HandTrackerCallbacks;
  private landmarker: HandLandmarkerLike | null = null;
  private video: HTMLVideoElement | null = null;
  private stream: MediaStream | null = null;
  private rafId: number | null = null;
  private running = false;
  private lastVideoTime = -1;
  private smoothX = 0;
  private smoothY = 0;
  private hasSmooth = false;

  constructor(callbacks: HandTrackerCallbacks) {
    this.callbacks = callbacks;
  }

  get isRunning(): boolean {
    return this.running;
  }

  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;
    this.callbacks.onStatus?.('Carregando câmera e detector de mão...');

    try {
      if (!this.landmarker) {
        const visionUrl = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/+esm';
        const vision = (await import(/* @vite-ignore */ visionUrl)) as {
          FilesetResolver: {
            forVisionTasks: (wasmBase: string) => Promise<unknown>;
          };
          HandLandmarker: {
            createFromOptions: (
              fileset: unknown,
              options: Record<string, unknown>,
            ) => Promise<HandLandmarkerLike>;
          };
        };

        const fileset = await vision.FilesetResolver.forVisionTasks(
          'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.18/wasm',
        );
        this.landmarker = await vision.HandLandmarker.createFromOptions(fileset, {
          baseOptions: {
            modelAssetPath:
              'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task',
            delegate: 'GPU',
          },
          runningMode: 'VIDEO',
          numHands: 1,
        });
      }

      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
        audio: false,
      });

      if (!this.running) {
        this.stop();
        return;
      }

      const video = document.createElement('video');
      video.playsInline = true;
      video.muted = true;
      video.srcObject = this.stream;
      await video.play();
      this.video = video;
      this.lastVideoTime = -1;
      this.hasSmooth = false;
      this.callbacks.onStatus?.('Rastreamento de mão ativo');

      const loop = (): void => {
        if (!this.running || !this.video || !this.landmarker) return;
        if (this.video.readyState >= 2 && this.video.currentTime !== this.lastVideoTime) {
          this.lastVideoTime = this.video.currentTime;
          const result = this.landmarker.detectForVideo(this.video, performance.now());
          const hand = result.landmarks?.[0];
          if (hand && hand.length > 8) {
            const indexTip = hand[8];
            const thumbTip = hand[4];
            const rawX = (1 - indexTip.x) * window.innerWidth;
            const rawY = indexTip.y * window.innerHeight;
            if (!this.hasSmooth) {
              this.smoothX = rawX;
              this.smoothY = rawY;
              this.hasSmooth = true;
            } else {
              this.smoothX += (rawX - this.smoothX) * 0.35;
              this.smoothY += (rawY - this.smoothY) * 0.35;
            }
            const dx = thumbTip.x - indexTip.x;
            const dy = thumbTip.y - indexTip.y;
            const isPinching = Math.hypot(dx, dy) < 0.055;
            this.callbacks.onHandMove(this.smoothX, this.smoothY, isPinching);
          } else {
            this.hasSmooth = false;
            this.callbacks.onHandLost();
          }
        }
        this.rafId = window.requestAnimationFrame(loop);
      };

      this.rafId = window.requestAnimationFrame(loop);
    } catch (err) {
      this.stop();
      const msg = err instanceof Error ? err.message : 'Erro ao ativar câmera/mão';
      this.callbacks.onError?.(msg);
    }
  }

  stop(): void {
    this.running = false;
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.video) {
      this.video.pause();
      this.video.srcObject = null;
      this.video = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.hasSmooth = false;
    this.callbacks.onHandLost();
  }
}
