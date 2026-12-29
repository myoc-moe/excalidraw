import type { ExcalidrawElement, FileId } from "@excalidraw/element/types";

import type { LayeredSceneRenderConfig } from "../scene/types";
import type { AppClassProperties } from "../types";

/**
 * SPIKE: a renderer that draws the static scene in place of the Canvas 2D one.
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
  /** whether it draws the dots of the ground itself */
  readonly drawsDots?: boolean;
  getStats(): SceneBackendStats;
  /** the longest side of the picture that the image is drawn from now, in px of
   * the whole image. 0 when there is none. For the test page: the same measure
   * for each renderer. */
  getPictureSize?(fileId: FileId): number;
  /** How many px the picture of an element has for each one that it needs. 0
   * when nothing shows, `undefined` when it is not a picture. Not for photos. */
  getSharpness?(element: ExcalidrawElement): number | undefined;
  destroy(): void;
}

export type SceneBackendStats = {
  /** draws of the scene since the start */
  draws: number;
  /** elements in the view with no picture, or only a placeholder */
  missing: number;
  /** elements in the view whose picture is not as sharp as it will get */
  pending: number;
  textureBytes: number;
  /** canvases and bitmaps in use that `document.createElement` did not make */
  bitmapBytes: number;
  /** anything else that is worth a line in the report */
  extra?: Record<string, number | string>;
};

export type SceneBackendFactory = (
  app: AppClassProperties,
  /** draw with Canvas 2D from now on, e.g. after a loss that does not end */
  fallBack: () => void,
) => SceneBackend | null;

const factories = new Map<string, SceneBackendFactory>();
let active: string | null = null;

export const registerSceneBackend = (
  name: string,
  factory: SceneBackendFactory,
) => {
  factories.set(name, factory);
};

/** For the editors that mount from now on. `null` or a name that is not
 * registered: Canvas 2D. */
export const setSceneBackend = (name: string | null) => {
  active = name;
};

export const getSceneBackendName = () => active;

/** The editor that mounted last, for a test page. A production build has no
 * other way to it. */
export const lastEditor: { app: AppClassProperties | null } = { app: null };

/** null when Canvas 2D has to draw */
export const createSceneBackend: SceneBackendFactory = (app, fallBack) => {
  lastEditor.app = app;
  const factory = active ? factories.get(active) : null;
  try {
    return factory?.(app, fallBack) ?? null;
  } catch (error) {
    console.error(error);
    return null;
  }
};
