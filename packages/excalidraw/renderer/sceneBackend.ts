import { WebGLBackend } from "./webgl/webglBackend";

import type { LayeredSceneRenderConfig } from "../scene/types";
import type { AppClassProperties, SceneRenderer } from "../types";

/**
 * MyOC: a renderer that draws the static scene in place of the Canvas 2D one.
 *
 * A backend has its own canvas, because the canvas of the editor already has a
 * 2D context. `CanvasLayers` keeps the ground (background color, dots, grid)
 * below it, so the canvas of a backend is transparent.
 */
export interface SceneBackend {
  readonly canvas: HTMLCanvasElement;
  /** Called with each change of the scene or the view, at most once a frame.
   * The backend decides what to draw, and draws at the latest in the next
   * frame. */
  render(scene: LayeredSceneRenderConfig): void;
  /** Draws now, so that the canvas can be read in the same task. The dots of the
   * ground are left out. */
  flush(): void;
  /** Frees what the last draw did not show: the page is hidden now. */
  goToBackground(): void;
  /** whether it draws the dots of the ground itself */
  readonly drawsDots?: boolean;
  /** For tests and measurements. */
  getStats(): SceneBackendStats;
  destroy(): void;
}

export type SceneBackendStats = {
  /** draws of the scene since the start */
  draws: number;
  /** elements in the view with no picture */
  missing: number;
  /** elements in the view whose picture is not as sharp as it will get */
  pending: number;
  textureBytes: number;
};

/** null when Canvas 2D has to draw: the host wants it, or the browser cannot do
 * the other one. */
export const createSceneBackend = (
  renderer: SceneRenderer,
  app: AppClassProperties,
  /** draw with Canvas 2D from now on, e.g. after a loss that does not end */
  fallBack: () => void,
): SceneBackend | null => {
  if (renderer !== "webgl") {
    return null;
  }
  try {
    return new WebGLBackend(app, fallBack);
  } catch (error) {
    console.warn("Excalidraw: no WebGL renderer, Canvas 2D draws", error);
    return null;
  }
};
