export type TotemState = 'idle' | 'listening' | 'thinking' | 'speaking';

export interface VoiceConfig {
  pipeline_mode: string;
  stt_provider?: string;
  tts_provider?: string;
  vad_engine: string;
  vad_silence_ms: number;
  vad_threshold: number;
  turn_debounce_ms?: number;
  turn_hesitation_ms?: number;
  wake_word_enabled: boolean;
  wake_word_phrase: string;
  barge_in_enabled: boolean;
  barge_in_sensitivity: number;
  filler_enabled: boolean;
  filler_delay_ms: number;
  tts_rate: number;
}

export interface ParticleColors {
  idle: string;
  listening: string;
  thinking: string;
  speaking: string;
}

export interface ParticlesConfig {
  count: number;
  base_speed: number;
  voice_reactivity: number;
  size_min: number;
  size_max: number;
  link_distance: number;
  colors: ParticleColors;
}

export interface UiConfig {
  animation_mode: string;
  background_color: string;
  show_debug_hud: boolean;
  particles: ParticlesConfig;
}

export interface TotemConfig {
  voice: VoiceConfig;
  ui: UiConfig;
}

export const DEFAULT_CONFIG: TotemConfig = {
  voice: {
    pipeline_mode: 'mock',
    stt_provider: 'mock',
    tts_provider: 'edge_tts',
    vad_engine: 'energy',
    vad_silence_ms: 350,
    vad_threshold: 0.5,
    turn_debounce_ms: 900,
    turn_hesitation_ms: 2400,
    wake_word_enabled: true,
    wake_word_phrase: 'E aí Totem',
    barge_in_enabled: true,
    barge_in_sensitivity: 0.6,
    filler_enabled: true,
    filler_delay_ms: 700,
    tts_rate: 1.05,
  },
  ui: {
    animation_mode: 'particles',
    background_color: '#05070d',
    show_debug_hud: true,
    particles: {
      count: 320,
      base_speed: 0.6,
      voice_reactivity: 3.5,
      size_min: 1.5,
      size_max: 4.0,
      link_distance: 110,
      colors: {
        idle: '#4f8cff',
        listening: '#22d3ee',
        thinking: '#a855f7',
        speaking: '#34d399',
      },
    },
  },
};

export function mergeTotemConfig(raw: unknown): TotemConfig {
  if (!raw || typeof raw !== 'object') {
    return structuredClone(DEFAULT_CONFIG);
  }
  const input = raw as Partial<TotemConfig>;
  const voice: VoiceConfig = {
    ...DEFAULT_CONFIG.voice,
    ...(input.voice ?? {}),
  };
  const uiInput = input.ui ?? ({} as Partial<UiConfig>);
  const particlesInput = uiInput.particles ?? ({} as Partial<ParticlesConfig>);
  const colorsInput = particlesInput.colors ?? ({} as Partial<ParticleColors>);

  return {
    voice,
    ui: {
      ...DEFAULT_CONFIG.ui,
      ...uiInput,
      particles: {
        ...DEFAULT_CONFIG.ui.particles,
        ...particlesInput,
        colors: {
          ...DEFAULT_CONFIG.ui.particles.colors,
          ...colorsInput,
        },
      },
    },
  };
}
