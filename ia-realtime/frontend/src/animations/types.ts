import { TotemState, UiConfig } from '../types/config';

export interface AnimationRenderer {
  init(canvas: HTMLCanvasElement, config: UiConfig): void;
  resize(width: number, height: number): void;
  setState(state: TotemState): void;
  setAudioLevel(level: number, bands?: Uint8Array): void;
  updateConfig(config: UiConfig): void;
  start(): void;
  destroy(): void;
  setLayoutSide?(side: 'center' | 'left'): void;
  setCompact?(compact: boolean): void;
  triggerWave?(durationMs?: number, side?: 'center' | 'left'): void;
  setPointer?(x: number, y: number, active: boolean): void;
}
