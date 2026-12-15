import { TotemState, VoiceConfig } from '../types/config';

export interface AudioSample {
  level: number;
  bands?: Uint8Array;
}

export interface AudioEngineCallbacks {
  onAudioChunk?: (base64Audio: string) => void;
  onAudioEnd?: () => void;
  onTranscript?: (text: string) => void;
  onSpeechActivity?: () => void;
  onBargeIn?: () => void;
  onMicStateChange?: (active: boolean) => void;
  onUnlockStateChange?: (unlocked: boolean) => void;
  onError?: (message: string) => void;
}

interface SpeechRecognitionResultItemLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionResultItemLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: {
    length: number;
    [index: number]: SpeechRecognitionResultLike;
  };
}

interface SpeechRecognitionInstance {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition ?? win.webkitSpeechRecognition ?? null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function base64ToArrayBuffer(base64: string): ArrayBuffer {
  const binary = window.atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return window.btoa(binary);
}

function pickSupportedRecorderMime(): string | undefined {
  if (typeof MediaRecorder === 'undefined') {
    return undefined;
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return undefined;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private playbackAnalyser: AnalyserNode | null = null;
  private micAnalyser: AnalyserNode | null = null;
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;
  private mediaRecorder: MediaRecorder | null = null;
  private recordedChunks: Blob[] = [];
  private discardRecording = false;
  private vadTimerId: number | null = null;

  private recognition: SpeechRecognitionInstance | null = null;
  private recognitionRestartTimer: number | null = null;
  private usingBrowserSpeech = false;

  private activeSources = new Set<AudioBufferSourceNode>();
  private nextStartTime = 0;
  private playbackGeneration = 0;

  private playbackTimeData = new Uint8Array(0);
  private playbackFreqData = new Uint8Array(0);
  private micTimeData = new Uint8Array(0);
  private micFreqData = new Uint8Array(0);

  private smoothedLevel = 0;
  private voiceConfig: VoiceConfig;
  private totemState: TotemState = 'idle';
  private readonly callbacks: AudioEngineCallbacks;

  private micActive = false;
  private speechActive = false;
  private speechOnsetFrames = 0;
  private speechStartTime = 0;
  private lastSpeechTimestamp = 0;
  private bargeInFrames = 0;

  constructor(voiceConfig: VoiceConfig, callbacks: AudioEngineCallbacks = {}) {
    this.voiceConfig = { ...voiceConfig };
    this.callbacks = callbacks;
  }

  get isMicActive(): boolean {
    return this.micActive;
  }

  get isPlaying(): boolean {
    return this.activeSources.size > 0;
  }

  get isUnlocked(): boolean {
    return this.ctx !== null && this.ctx.state === 'running';
  }

  updateVoiceConfig(config: VoiceConfig): void {
    this.voiceConfig = { ...config };
  }

  setTotemState(state: TotemState): void {
    this.totemState = state;
  }

  initContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
      this.playbackAnalyser = this.ctx.createAnalyser();
      this.playbackAnalyser.fftSize = 256;
      this.playbackAnalyser.smoothingTimeConstant = 0.72;
      this.playbackAnalyser.connect(this.ctx.destination);

      this.playbackTimeData = new Uint8Array(this.playbackAnalyser.fftSize);
      this.playbackFreqData = new Uint8Array(this.playbackAnalyser.frequencyBinCount);

      this.ctx.addEventListener('statechange', () => {
        this.callbacks.onUnlockStateChange?.(this.isUnlocked);
      });
    }
    return this.ctx;
  }

  async unlock(): Promise<boolean> {
    const ctx = this.initContext();
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        return false;
      }
    }
    const unlocked = ctx.state === 'running';
    this.callbacks.onUnlockStateChange?.(unlocked);
    return unlocked;
  }

  private enqueueChain: Promise<void> = Promise.resolve();

  async enqueueBase64Audio(base64Data: string, _format = 'mp3'): Promise<void> {
    this.enqueueChain = this.enqueueChain
      .then(() => this._enqueueBase64AudioImpl(base64Data, _format))
      .catch(() => {});
    return this.enqueueChain;
  }

  private async _enqueueBase64AudioImpl(base64Data: string, _format = 'mp3'): Promise<void> {
    if (!base64Data) {
      return;
    }
    const ctx = this.initContext();
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Browser may still block until user gesture.
      }
    }

    const generation = this.playbackGeneration;
    let decoded: AudioBuffer;
    try {
      const rawBuffer = base64ToArrayBuffer(base64Data);
      decoded = await ctx.decodeAudioData(rawBuffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to decode audio';
      this.callbacks.onError?.(msg);
      return;
    }

    if (generation !== this.playbackGeneration || !this.playbackAnalyser) {
      return;
    }

    const clipGain = ctx.createGain();
    clipGain.gain.value = this.computeClipNormalizationGain(decoded);
    clipGain.connect(this.playbackAnalyser);

    const source = ctx.createBufferSource();
    source.buffer = decoded;
    source.connect(clipGain);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.015, this.nextStartTime);
    this.nextStartTime = startAt + decoded.duration;

    this.activeSources.add(source);
    source.onended = () => {
      this.activeSources.delete(source);
      source.disconnect();
      clipGain.disconnect();
      if (this.activeSources.size === 0) {
        this.nextStartTime = 0;
      }
    };

    source.start(startAt);
  }

  clearPlaybackBuffer(): void {
    this.playbackGeneration += 1;
    for (const source of this.activeSources) {
      try {
        source.onended = null;
        source.stop(0);
      } catch {
        // Ignore already-stopped source errors.
      }
      source.disconnect();
    }
    this.activeSources.clear();
    this.nextStartTime = 0;
  }

  sampleLevel(): AudioSample {
    if (this.activeSources.size > 0 && this.playbackAnalyser) {
      this.playbackAnalyser.getByteTimeDomainData(this.playbackTimeData);
      this.playbackAnalyser.getByteFrequencyData(this.playbackFreqData);
      const rms = this.computeTimeDomainRms(this.playbackTimeData);
      const level = clamp(rms * 3.4, 0, 1);
      this.smoothedLevel = this.smoothedLevel * 0.45 + level * 0.55;
      return {
        level: this.smoothedLevel,
        bands: this.playbackFreqData,
      };
    }

    if (this.micActive && this.micAnalyser) {
      this.micAnalyser.getByteTimeDomainData(this.micTimeData);
      this.micAnalyser.getByteFrequencyData(this.micFreqData);
      const rms = this.computeTimeDomainRms(this.micTimeData);
      const level = clamp(rms * 3.0, 0, 1);
      this.smoothedLevel = this.smoothedLevel * 0.5 + level * 0.5;
      return {
        level: this.smoothedLevel,
        bands: this.micFreqData,
      };
    }

    this.smoothedLevel *= 0.86;
    if (this.smoothedLevel < 0.002) {
      this.smoothedLevel = 0;
    }
    return { level: this.smoothedLevel };
  }

  async startMic(): Promise<boolean> {
    if (this.micActive) {
      return true;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      this.callbacks.onError?.('Microfone não suportado neste navegador.');
      return false;
    }

    const speechCtor =
      this.voiceConfig.stt_provider === 'browser_speech' ? getSpeechRecognitionCtor() : null;
    this.usingBrowserSpeech = speechCtor !== null;

    if (!this.usingBrowserSpeech && typeof MediaRecorder === 'undefined') {
      this.callbacks.onError?.('Gravação MediaRecorder não suportada neste navegador.');
      return false;
    }

    try {
      await this.unlock();
      const ctx = this.initContext();
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
        },
      });

      this.micStream = stream;
      this.micSource = ctx.createMediaStreamSource(stream);

      this.micAnalyser = ctx.createAnalyser();
      this.micAnalyser.fftSize = 256;
      this.micAnalyser.smoothingTimeConstant = 0.7;
      this.micTimeData = new Uint8Array(this.micAnalyser.fftSize);
      this.micFreqData = new Uint8Array(this.micAnalyser.frequencyBinCount);
      this.micSource.connect(this.micAnalyser);

      this.micActive = true;
      this.speechActive = false;
      this.speechOnsetFrames = 0;
      this.speechStartTime = 0;
      this.bargeInFrames = 0;
      this.vadTimerId = window.setInterval(() => this.pollMicVad(), 50);

      if (speechCtor) {
        this.startBrowserSpeechRecognition(speechCtor);
      }

      this.callbacks.onMicStateChange?.(true);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Falha ao acessar microfone.';
      this.callbacks.onError?.(msg);
      this.stopMic();
      return false;
    }
  }

  stopMic(): void {
    if (this.vadTimerId !== null) {
      window.clearInterval(this.vadTimerId);
      this.vadTimerId = null;
    }

    this.stopBrowserSpeechRecognition();
    this.usingBrowserSpeech = false;

    this.stopRecorder(true);
    this.speechActive = false;
    this.speechOnsetFrames = 0;
    this.speechStartTime = 0;

    if (this.micSource) {
      this.micSource.disconnect();
      this.micSource = null;
    }
    if (this.micAnalyser) {
      this.micAnalyser.disconnect();
      this.micAnalyser = null;
    }
    if (this.micStream) {
      for (const track of this.micStream.getTracks()) {
        track.stop();
      }
      this.micStream = null;
    }

    if (this.micActive) {
      this.micActive = false;
      this.callbacks.onMicStateChange?.(false);
    }
  }

  async toggleMic(): Promise<boolean> {
    if (this.micActive) {
      this.stopMic();
      return false;
    }
    return this.startMic();
  }

  destroy(): void {
    this.stopMic();
    this.clearPlaybackBuffer();
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.playbackAnalyser = null;
  }

  private computeClipNormalizationGain(buffer: AudioBuffer): number {
    const channel = buffer.getChannelData(0);
    if (channel.length === 0) {
      return 1;
    }
    let sumSq = 0;
    let activeCount = 0;
    let maxPeak = 0;
    for (let i = 0; i < channel.length; i++) {
      const s = Math.abs(channel[i]);
      if (s > maxPeak) {
        maxPeak = s;
      }
      if (s >= 0.01) {
        sumSq += s * s;
        activeCount++;
      }
    }
    if (activeCount === 0 || maxPeak <= 0.001) {
      return 1;
    }
    const rms = Math.sqrt(sumSq / activeCount);
    const desiredGain = clamp(0.16 / Math.max(rms, 0.02), 0.65, 2.2);
    const headroomGain = 0.95 / maxPeak;
    return Math.min(desiredGain, headroomGain);
  }

  private startBrowserSpeechRecognition(Ctor: SpeechRecognitionConstructor): void {
    this.stopBrowserSpeechRecognition();
    const recognition = new Ctor();
    recognition.lang = 'pt-BR';
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      if (this.totemState === 'thinking' || this.totemState === 'speaking' || this.isPlaying) {
        return;
      }
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = (result[0]?.transcript ?? '').trim();
        if (!transcript) {
          continue;
        }
        if (!result.isFinal) {
          this.callbacks.onSpeechActivity?.();
          continue;
        }
        this.callbacks.onTranscript?.(transcript);
      }
    };

    recognition.onerror = (event) => {
      if (event.error === 'not-allowed' || event.error === 'service-not-allowed') {
        this.callbacks.onError?.('Permissão de reconhecimento de voz negada.');
        return;
      }
      if (this.micActive && this.usingBrowserSpeech && this.recognition === recognition) {
        if (this.recognitionRestartTimer !== null) {
          window.clearTimeout(this.recognitionRestartTimer);
        }
        this.recognitionRestartTimer = window.setTimeout(() => {
          this.recognitionRestartTimer = null;
          if (this.micActive && this.usingBrowserSpeech) {
            this.startBrowserSpeechRecognition(Ctor);
          }
        }, 350);
      }
    };

    recognition.onend = () => {
      if (!this.micActive || !this.usingBrowserSpeech || this.recognition !== recognition) {
        return;
      }
      if (this.recognitionRestartTimer !== null) {
        window.clearTimeout(this.recognitionRestartTimer);
      }
      this.recognitionRestartTimer = window.setTimeout(() => {
        this.recognitionRestartTimer = null;
        if (this.micActive && this.usingBrowserSpeech) {
          this.startBrowserSpeechRecognition(Ctor);
        }
      }, 150);
    };

    this.recognition = recognition;
    try {
      recognition.start();
    } catch {
      if (this.micActive && this.usingBrowserSpeech) {
        if (this.recognitionRestartTimer !== null) {
          window.clearTimeout(this.recognitionRestartTimer);
        }
        this.recognitionRestartTimer = window.setTimeout(() => {
          this.recognitionRestartTimer = null;
          if (this.micActive && this.usingBrowserSpeech) {
            this.startBrowserSpeechRecognition(Ctor);
          }
        }, 350);
      }
    }
  }

  private stopBrowserSpeechRecognition(): void {
    if (this.recognitionRestartTimer !== null) {
      window.clearTimeout(this.recognitionRestartTimer);
      this.recognitionRestartTimer = null;
    }
    if (this.recognition) {
      const rec = this.recognition;
      this.recognition = null;
      rec.onresult = null;
      rec.onerror = null;
      rec.onend = null;
      try {
        rec.stop();
      } catch {
        // Ignore stop errors if recognition was inactive.
      }
    }
  }

  private computeTimeDomainRms(samples: Uint8Array): number {
    let sumSq = 0;
    for (let i = 0; i < samples.length; i++) {
      const centered = (samples[i] - 128) / 128;
      sumSq += centered * centered;
    }
    return Math.sqrt(sumSq / Math.max(1, samples.length));
  }

  private startRecorder(startedAt: number): void {
    if (!this.micStream) {
      return;
    }
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      return;
    }

    const mimeType = pickSupportedRecorderMime();
    const recorder = mimeType
      ? new MediaRecorder(this.micStream, { mimeType })
      : new MediaRecorder(this.micStream);

    this.recordedChunks = [];
    this.discardRecording = false;
    this.mediaRecorder = recorder;

    recorder.ondataavailable = (event: BlobEvent) => {
      if (event.data && event.data.size > 0) {
        this.recordedChunks.push(event.data);
      }
    };

    recorder.onstop = () => {
      const shouldDiscard = this.discardRecording;
      const chunks = this.recordedChunks;
      const elapsed = performance.now() - startedAt;
      const resolvedMime = recorder.mimeType || mimeType || 'audio/webm';
      this.recordedChunks = [];
      if (this.mediaRecorder === recorder) {
        this.mediaRecorder = null;
      }

      if (shouldDiscard || elapsed < 350 || chunks.length === 0) {
        return;
      }

      const blob = new Blob(chunks, { type: resolvedMime });
      if (blob.size < 1000) {
        return;
      }

      void blob.arrayBuffer().then((buffer) => {
        const base64 = arrayBufferToBase64(buffer);
        this.callbacks.onAudioChunk?.(base64);
        this.callbacks.onAudioEnd?.();
      });
    };

    recorder.start();
  }

  private stopRecorder(discard: boolean): void {
    this.discardRecording = discard;
    if (this.mediaRecorder && this.mediaRecorder.state !== 'inactive') {
      try {
        this.mediaRecorder.stop();
      } catch {
        // Ignore recorder stop errors if track already ended.
      }
    }
  }

  private pollMicVad(): void {
    if (!this.micActive || !this.micAnalyser) {
      return;
    }

    this.micAnalyser.getByteTimeDomainData(this.micTimeData);
    const rms = this.computeTimeDomainRms(this.micTimeData);
    const now = performance.now();

    const vadRmsThreshold = 0.015 + clamp(this.voiceConfig.vad_threshold, 0, 1) * 0.06;
    const bargeRmsThreshold = 0.02 + (1 - clamp(this.voiceConfig.barge_in_sensitivity, 0, 1)) * 0.07;

    const currentlySpeaking = this.totemState === 'speaking' || this.isPlaying;
    let bargeTriggered = false;

    if (currentlySpeaking && this.voiceConfig.barge_in_enabled) {
      if (rms >= bargeRmsThreshold) {
        this.bargeInFrames += 1;
        if (this.bargeInFrames >= 2) {
          this.bargeInFrames = 0;
          this.clearPlaybackBuffer();
          this.speechActive = true;
          this.speechOnsetFrames = 0;
          this.speechStartTime = now;
          this.lastSpeechTimestamp = now;
          bargeTriggered = true;
          this.callbacks.onBargeIn?.();
          if (!this.usingBrowserSpeech) {
            this.startRecorder(now);
          }
        }
      } else {
        this.bargeInFrames = 0;
      }
    } else {
      this.bargeInFrames = 0;
    }

    // In browser_speech mode, SpeechRecognition handles transcription; notify speech activity for turn debounce.
    if (this.usingBrowserSpeech) {
      if (this.totemState !== 'thinking' && !currentlySpeaking && rms >= vadRmsThreshold) {
        this.callbacks.onSpeechActivity?.();
      }
      return;
    }

    if (this.totemState === 'thinking' || (currentlySpeaking && !bargeTriggered)) {
      if (this.speechActive) {
        this.speechActive = false;
        this.stopRecorder(true);
      }
      this.speechOnsetFrames = 0;
      return;
    }

    if (!this.speechActive) {
      if (rms >= vadRmsThreshold) {
        this.speechOnsetFrames += 1;
        if (this.speechOnsetFrames >= 2) {
          this.speechActive = true;
          this.speechOnsetFrames = 0;
          this.speechStartTime = now;
          this.lastSpeechTimestamp = now;
          this.startRecorder(now);
        }
      } else {
        this.speechOnsetFrames = 0;
      }
      return;
    }

    if (rms >= vadRmsThreshold) {
      this.lastSpeechTimestamp = now;
    }

    const silenceMs = Math.max(this.voiceConfig.vad_silence_ms, 600);
    if (rms < vadRmsThreshold && now - this.lastSpeechTimestamp >= silenceMs) {
      const durationMs = now - this.speechStartTime;
      this.speechActive = false;
      this.speechOnsetFrames = 0;
      this.stopRecorder(durationMs < 350);
    }
  }
}
