import type { LayeredSceneRenderConfig } from "../scene/types";

/** MyOC spike: what an editor draws its scene with. */
export type SceneRendererName = "canvas" | "webgl" | "webgpu";

export type SceneRendererStats = {
  /** draws of the scene since the start: the same number at rest */
  draws: number;
  /** of the last draw */
  drawCalls: number;
  textureBytes: number;
  textureLimitBytes: number;
  /** pictures and elements in the view that are not at their final sharpness */
  pending: number;
  uploads: number;
  /** ms of the main thread in the draws since the start */
  drawTime: number;
  device: string;
};

export interface SceneRenderer {
  readonly name: SceneRendererName;
  /** False when Canvas 2D has to draw: it is not ready, or cannot run. */
  render: (scene: LayeredSceneRenderConfig) => boolean;
  /** The canvas that shows the scene, drawn just now, or null. */
  getCanvas: () => HTMLCanvasElement | null;
  getStats: () => SceneRendererStats;
  destroy: () => void;
}

declare global {
  interface Window {
    EXCALIDRAW_RENDERER?: SceneRendererName;
  }
}

/** The switch: `window.EXCALIDRAW_RENDERER` or `?renderer=`. */
export const getRequestedRenderer = (ownerWindow: Window) =>
  ownerWindow.EXCALIDRAW_RENDERER ??
  new URLSearchParams(ownerWindow.location?.search ?? "").get("renderer") ??
  "canvas";
