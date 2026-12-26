import type { SparseMask } from '../model/types';

export type ImageTileSource = {
  width: number;
  height: number;
  flood?(seed: Extract<SegmentationPrompt, { kind: 'seed' }>): Promise<SparseMask>;
  readRgba(
    x: number,
    y: number,
    width: number,
    height: number,
    cols?: number,
    rows?: number,
  ): Promise<Uint8Array>;
};

export type SegmentationPrompt =
  | { kind: 'box'; bbox: [number, number, number, number] }
  | { kind: 'points'; points: Array<{ x: number; y: number; label: 1 | 0 }> }
  | { kind: 'scribbles'; fgMask: SparseMask; bgMask: SparseMask }
  | { kind: 'seed'; x: number; y: number; tolerance: number; contiguous: boolean };

export interface InteractiveSegmentationProvider {
  readonly id: string;
  readonly name: string;
  readonly supportedPrompts: Array<SegmentationPrompt['kind']>;
  isReady(): boolean;
  init(onProgress?: (ratio: number, status: string) => void): Promise<void>;
  setImage(image: ImageTileSource): Promise<void>;
  predict(prompts: SegmentationPrompt[], options?: Record<string, unknown>): Promise<SparseMask>;
  dispose(): Promise<void>;
}
