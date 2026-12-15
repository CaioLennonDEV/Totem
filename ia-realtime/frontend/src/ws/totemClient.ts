import { DEFAULT_CONFIG, TotemConfig, TotemState, mergeTotemConfig } from '../types/config';

export interface AudioOutMessage {
  type: 'audio_out';
  format: 'mp3' | 'wav' | string;
  sample_rate?: number;
  data: string;
  text?: string;
}

export interface MetricsMessage {
  type: 'metrics';
  ttfa_ms: number;
  stt_ms?: number;
  llm_ms?: number;
  tts_ms?: number;
  pipeline_mode?: string;
}

export interface DiagData {
  estagio?: string;
  nome_usuario?: string;
  setor_usuario?: string;
  dor?: string;
  quem_sofre?: string;
  ideia_lapidada?: string;
  solucao?: string;
  pontos_cegos_auditados?: string;
  ideia_confirmada?: boolean;
  mvp_definido?: boolean;
  foco?: string;
  turns_in_stage?: number;
  matriz_entregue?: boolean;
  caminho_1?: string;
  caminho_2?: string;
}

export interface MatrixData {
  resposta?: string;
  estagio_atual?: string;
  nome_usuario?: string;
  setor_usuario?: string;
  matriz_entregue?: boolean;
  items?: Array<[string, string]>;
}

export type ServerMessage =
  | { type: 'state'; state: TotemState; ttfa_ms?: number }
  | AudioOutMessage
  | { type: 'speak_text'; text: string; rate?: number }
  | { type: 'interrupt' }
  | MetricsMessage
  | { type: 'transcript'; text: string; wake_matched?: boolean }
  | { type: 'diag'; data: DiagData }
  | { type: 'matrix'; data: MatrixData }
  | { type: 'error'; message: string };

export type TtsProviderChoice = 'elevenlabs' | 'piper' | 'kokoro' | 'qwen3_tts' | 'mms_tts' | 'tiny_voca';

export type ClientMessage =
  | { type: 'text_input'; text: string }
  | { type: 'audio_chunk'; data: string }
  | { type: 'audio_end' }
  | { type: 'interrupt' }
  | { type: 'reset' }
  | { type: 'state_hint'; state: TotemState }
  | { type: 'set_tts_provider'; provider: TtsProviderChoice };

export interface TotemClientHandlers {
  onState?: (state: TotemState, ttfaMs?: number) => void;
  onAudioOut?: (msg: AudioOutMessage) => void;
  onSpeakText?: (text: string, rate?: number) => void;
  onInterrupt?: () => void;
  onMetrics?: (metrics: MetricsMessage) => void;
  onTranscript?: (text: string, wakeMatched?: boolean) => void;
  onDiag?: (data: DiagData) => void;
  onMatrix?: (data: MatrixData) => void;
  onError?: (message: string) => void;
  onConnectionChange?: (connected: boolean) => void;
}

export function getDefaultWsUrl(path = '/ws/totem'): string {
  const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${protocol}//${window.location.host}${path}`;
}

export async function fetchTotemConfig(url = '/api/config'): Promise<TotemConfig> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (!response.ok) {
      return structuredClone(DEFAULT_CONFIG);
    }
    const data: unknown = await response.json();
    return mergeTotemConfig(data);
  } catch {
    return structuredClone(DEFAULT_CONFIG);
  } finally {
    window.clearTimeout(timer);
  }
}

export class TotemClient {
  private ws: WebSocket | null = null;
  private readonly handlers: TotemClientHandlers;
  private readonly path: string;
  private activeUrl: string | null = null;
  private reconnectDelayMs = 800;
  private reconnectTimer: number | null = null;
  private manuallyClosed = false;

  constructor(handlers: TotemClientHandlers = {}, path = '/ws/totem') {
    this.handlers = handlers;
    this.path = path;
  }

  get isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }

  connect(customUrl?: string): void {
    this.manuallyClosed = false;
    if (customUrl) {
      this.activeUrl = customUrl;
      if (this.ws) {
        this.ws.close();
        this.ws = null;
      }
      if (this.reconnectTimer !== null) {
        window.clearTimeout(this.reconnectTimer);
        this.reconnectTimer = null;
      }
    } else if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const url = this.activeUrl ?? getDefaultWsUrl(this.path);
    const socket = new WebSocket(url);
    this.ws = socket;

    socket.addEventListener('open', () => {
      this.reconnectDelayMs = 800;
      this.handlers.onConnectionChange?.(true);
    });

    socket.addEventListener('message', (event) => {
      this.handleRawMessage(event.data);
    });

    socket.addEventListener('close', () => {
      if (this.ws === socket) {
        this.ws = null;
      }
      this.handlers.onConnectionChange?.(false);
      if (!this.manuallyClosed) {
        this.scheduleReconnect();
      }
    });

    socket.addEventListener('error', () => {
      // Close event handles reconnect scheduling.
    });
  }

  disconnect(): void {
    this.manuallyClosed = true;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  sendTextInput(text: string): boolean {
    return this.send({ type: 'text_input', text });
  }

  sendAudioChunk(data: string): boolean {
    return this.send({ type: 'audio_chunk', data });
  }

  sendAudioEnd(): boolean {
    return this.send({ type: 'audio_end' });
  }

  sendInterrupt(): boolean {
    return this.send({ type: 'interrupt' });
  }

  sendReset(): boolean {
    return this.send({ type: 'reset' });
  }

  sendStateHint(state: TotemState): boolean {
    return this.send({ type: 'state_hint', state });
  }

  sendTtsProvider(provider: TtsProviderChoice): boolean {
    return this.send({ type: 'set_tts_provider', provider });
  }

  private send(payload: ClientMessage): boolean {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    this.ws.send(JSON.stringify(payload));
    return true;
  }

  private handleRawMessage(raw: unknown): void {
    if (typeof raw !== 'string') {
      return;
    }
    let parsed: ServerMessage;
    try {
      parsed = JSON.parse(raw) as ServerMessage;
    } catch {
      return;
    }

    switch (parsed.type) {
      case 'state':
        this.handlers.onState?.(parsed.state, parsed.ttfa_ms);
        break;
      case 'audio_out':
        this.handlers.onAudioOut?.(parsed);
        break;
      case 'speak_text':
        this.handlers.onSpeakText?.(parsed.text, parsed.rate);
        break;
      case 'interrupt':
        this.handlers.onInterrupt?.();
        break;
      case 'metrics':
        this.handlers.onMetrics?.(parsed);
        break;
      case 'transcript':
        this.handlers.onTranscript?.(parsed.text, parsed.wake_matched);
        break;
      case 'diag':
        this.handlers.onDiag?.(parsed.data);
        break;
      case 'matrix':
        this.handlers.onMatrix?.(parsed.data);
        break;
      case 'error':
        this.handlers.onError?.(parsed.message);
        break;
    }
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== null) {
      return;
    }
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(this.reconnectDelayMs * 1.6, 5000);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, delay);
  }
}
