import { isShallowEqual } from "@excalidraw/common";
import { elementWithCanvasCache } from "@excalidraw/element";

import type { Bounds } from "@excalidraw/common";
import type { NonDeletedExcalidrawElement } from "@excalidraw/element/types";

import { Ground } from "./ground";
import { getShownBounds, growBounds, Overview } from "./overview";
import {
  createGrownViewTest,
  getViewBounds,
  getViewMatrix,
  invertMatrix,
  isBoxInside,
  matrixToCSS,
  multiplyMatrices,
} from "./viewMatrix";

import type { DrawnView } from "./overview";
import type { SceneBackend } from "./sceneBackend";
import type { Matrix } from "./viewMatrix";
import type {
  CanvasLayersRenderConfig,
  LayeredSceneRenderConfig,
  SceneDrawing,
  StaticCanvasRenderConfig,
} from "../scene/types";

/** The settings of the ground. They change nothing on the scene. */
export const GROUND_CONFIG_KEYS: readonly (keyof StaticCanvasRenderConfig)[] = [
  "renderGrid",
  "gridColorBold",
  "gridColorRegular",
  "renderDotGrid",
  "dotGridStrength",
  "dotGridSpacing",
  "dotGridBoldEvery",
  "dotGridRadius",
  "dotGridBoldRadius",
  "dotGridColor",
  "dotGridBoldColor",
];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** ms without a draw before the overview is made */
const OVERVIEW_DELAY = 200;

/** A drawing during a zoom or a pan shows this many times the width and the
 * height of the view, so that the next steps can move it. More is softer. */
const GROWTH = 1.3;
/** The same for a zoom out, which makes the drawing sharper with each step. */
const ZOOM_OUT_GROWTH = 1.5;

/** A draw that fails is tried again, but not when the last failure is less than
 * this long ago, in ms: it would go on forever. */
const RETRY_INTERVAL = 1000;

/** ms after the last step of a pan until the scene is drawn */
const PAN_END_DELAY = 80;
/** How many of these delays a pan lasts while the pointer is still down. On a
 * slow device the steps can be further apart than one delay. A draw between
 * them would slow it down more. */
const PAN_HELD_DELAYS = 3;

/** Whether two views show at least half of the smaller one in common. A zoom
 * around a point of the view always does. */
const shareHalf = (a: Bounds, b: Bounds) => {
  const getArea = ([x1, y1, x2, y2]: Bounds) =>
    Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const common: Bounds = [
    Math.max(a[0], b[0]),
    Math.max(a[1], b[1]),
    Math.min(a[2], b[2]),
    Math.min(a[3], b[3]),
  ];
  return getArea(common) >= Math.min(getArea(a), getArea(b)) / 2;
};

/**
 * MyOC: keeps a zoom and a pan smooth. The scene is not drawn on each step: the
 * canvas with the last drawing is moved and scaled with CSS, and the scene is
 * drawn at the end. When the view leaves the last drawing and the overview
 * cannot fill the edges, the scene is drawn in between, with more than the view
 * shows.
 *
 * Three layers lie on each other for that:
 * - the ground, with the background color and the dots or the grid. It changes
 *   on each step, because dots that grow with the scene look wrong.
 * - the overview, which fills the edges that a zoom out uncovers
 * - the scene, which has no background here
 */
export class CanvasLayers implements CanvasLayersRenderConfig {
  private mounted: {
    ground: Ground;
    overview: Overview;
    scene: HTMLCanvasElement;
  } | null = null;
  /** what the scene canvas shows */
  private drawn:
    | (DrawnView & {
        bounds: Bounds;
        frame: number;
        elements: ReadonlySet<NonDeletedExcalidrawElement>;
        zoom: number;
        /** with stretched elements */
        isFromZoom: boolean;
      })
    | null = null;
  /** set during a pan */
  private panEndTimer: { id: number; window: Window } | null = null;
  /** where CSS moved the drawing of the scene to */
  private moved: Matrix | null = null;
  private drawnGround: Record<string, unknown> | null = null;
  private lastFailure = -Infinity;

  /** the last scene that was drawn, for the overview */
  private lastScene: LayeredSceneRenderConfig | null = null;
  /** 1 x 1, for `getColorAt` */
  private picker: CanvasRenderingContext2D | null = null;
  private overviewTimer: { id: number; window: Window } | null = null;
  /** MyOC: draws the scene in place of the scene canvas */
  backend: SceneBackend | null = null;

  constructor(
    private readonly options: {
      /** The overview waits meanwhile, because making it would disturb a pen
       * stroke. A pan ends later. */
      isPointerDown: () => boolean;
      /** draws the scene in the next frame */
      requestRepaint: () => void;
    },
  ) {}

  /** Puts the layers of an editor into its wrapper. */
  mount(wrapper: HTMLElement, scene: HTMLCanvasElement) {
    this.reset();
    const document = wrapper.ownerDocument;
    const ground = new Ground(document);
    const overview = new Overview(document);
    overview.canvas.classList.add("excalidraw__canvas");
    scene.style.transformOrigin = "0 0";
    wrapper.replaceChildren(ground.element, overview.canvas, scene);
    this.mounted = { ground, overview, scene };
  }

  /** MyOC: call it after `mount`. */
  setBackend(backend: SceneBackend | null) {
    // what the other renderer drew is gone
    this.reset();
    this.backend?.canvas.remove();
    this.backend = backend;
    if (backend && this.mounted) {
      const { scene } = this.mounted;
      scene.width = 0;
      scene.height = 0;
      scene.after(backend.canvas);
    }
  }

  /** Draws the ground, and lets the backend draw the scene. */
  renderWithBackend(scene: LayeredSceneRenderConfig) {
    this.updateGround(
      this.backend!.drawsDots && scene.renderConfig.renderDotGrid
        ? {
            ...scene,
            renderConfig: { ...scene.renderConfig, renderDotGrid: false },
          }
        : scene,
    );
    this.backend!.render(scene);
  }

  /** Call it before each step of a pan by hand. */
  addPanStep() {
    if (this.mounted) {
      this.startPanEndTimer(PAN_HELD_DELAYS);
    }
  }

  private startPanEndTimer(heldDelays: number) {
    this.clearPanEndTimer();
    const ownerWindow = this.mounted!.scene.ownerDocument.defaultView ?? window;
    this.panEndTimer = {
      window: ownerWindow,
      id: ownerWindow.setTimeout(() => {
        this.panEndTimer = null;
        if (heldDelays > 1 && this.options.isPointerDown()) {
          this.startPanEndTimer(heldDelays - 1);
        } else {
          this.options.requestRepaint();
        }
      }, PAN_END_DELAY),
    };
  }

  isPanning() {
    return this.panEndTimer !== null;
  }

  isMissing(element: NonDeletedExcalidrawElement) {
    return (
      !this.drawn?.elements.has(element) &&
      !!this.mounted?.overview.isMissing(element)
    );
  }

  private clearPanEndTimer() {
    if (this.panEndTimer) {
      this.panEndTimer.window.clearTimeout(this.panEndTimer.id);
      this.panEndTimer = null;
    }
  }

  /** Frees the memory and the timers. The next draw starts again from here:
   * React's strict mode unmounts an editor and mounts it again. */
  reset() {
    this.clearOverviewTimer();
    this.clearPanEndTimer();
    this.lastScene = null;
    this.drawn = null;
    this.drawnGround = null;
    if (this.mounted) {
      this.moveScene(null);
      this.mounted.overview.clear();
      this.mounted.ground.reset();
    }
  }

  recover() {
    this.reset();
    elementWithCanvasCache.freeWaiting();
    const now = performance.now();
    if (now - this.lastFailure > RETRY_INTERVAL) {
      this.options.requestRepaint();
    }
    this.lastFailure = now;
  }

  /**
   * Call it before each draw of the scene. Returns null when the scene needs
   * no draw, because its last drawing was moved to the new view.
   */
  update(scene: LayeredSceneRenderConfig): SceneDrawing | null {
    if (!this.mounted) {
      return { shrink: null, visibleElements: scene.visibleElements };
    }
    const { appState, layers } = scene;
    const { overview } = this.mounted;
    this.updateGround(scene);

    const matrix = getViewMatrix(appState);
    const viewBounds = getViewBounds(appState);
    const { width, height, zoom, shouldCacheIgnoreZoom } = appState;
    if (
      this.drawn?.frame === layers.frame &&
      (shouldCacheIgnoreZoom ||
        // a pan after a zoom draws the sharp scene first
        (this.isPanning() &&
          !this.drawn.isFromZoom &&
          this.drawn.zoom === zoom.value)) &&
      shareHalf(this.drawn.bounds, viewBounds) &&
      (isBoxInside(
        multiplyMatrices(this.drawn.matrix, invertMatrix(matrix)),
        appState,
      ) ||
        overview.covers(1, this.drawn, scene))
    ) {
      this.clearOverviewTimer();
      this.moveScene(multiplyMatrices(matrix, invertMatrix(this.drawn.matrix)));
      overview.show(matrix, this.drawn, layers.content);
      return null;
    }

    const isSameView =
      !!this.drawn && isShallowEqual(this.drawn.matrix, matrix);
    const view = { matrix, width, height };
    const growth = this.getGrowth(scene, view);
    const bounds = growBounds(viewBounds, growth);
    const shrink: Matrix | null =
      growth > 1
        ? [
            1 / growth,
            0,
            0,
            1 / growth,
            (width * (1 - 1 / growth)) / 2,
            (height * (1 - 1 / growth)) / 2,
          ]
        : null;
    let { visibleElements } = scene;
    if (shrink) {
      const isShown = createGrownViewTest(appState, growth);
      visibleElements = Array.from(scene.elementsMap.values()).filter(
        (element) => isShown(getShownBounds(element, scene)),
      );
    }
    this.moveScene(shrink && invertMatrix(shrink));
    overview.hide();
    this.drawn = {
      ...view,
      matrix: shrink ? multiplyMatrices(shrink, matrix) : matrix,
      bounds,
      frame: layers.frame,
      elements: new Set(visibleElements),
      zoom: zoom.value,
      isFromZoom: shouldCacheIgnoreZoom,
    };
    this.scheduleOverview(scene, isSameView);
    return { shrink, visibleElements };
  }

  /** How many times the width and the height of the view to draw. */
  private getGrowth(scene: LayeredSceneRenderConfig, view: DrawnView) {
    const { zoom, shouldCacheIgnoreZoom, selectedElementsAreBeingDragged } =
      scene.appState;
    if (
      !(shouldCacheIgnoreZoom || this.isPanning()) ||
      // each step of a drag draws, and can have its own order of the elements
      selectedElementsAreBeingDragged
    ) {
      return 1;
    }
    const growth =
      this.drawn && zoom.value < this.drawn.zoom ? ZOOM_OUT_GROWTH : GROWTH;
    // e.g. for a GIF, whose frames draw in the middle of a move
    return this.mounted!.overview.covers(growth, view, scene) ? 1 : growth;
  }

  /** The color `[r, g, b, a]` that shows at a point, in CSS px from the top
   * left of the editor. */
  getColorAt(x: number, y: number): Uint8ClampedArray {
    const { ground, overview, scene } = this.mounted!;
    const layers: [HTMLCanvasElement, Matrix][] = [
      [this.backend?.canvas ?? scene, this.moved ?? IDENTITY],
    ];
    this.backend?.flush();
    if (overview.moved) {
      layers.unshift([overview.canvas, overview.moved]);
    }
    if (!this.picker) {
      const canvas = scene.ownerDocument.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      this.picker = canvas.getContext("2d", { willReadFrequently: true })!;
    }
    const context = this.picker;
    context.clearRect(0, 0, 1, 1);
    ground.drawColorAt(context, x, y);
    for (const [layer, matrix] of layers) {
      const [a, b, c, d, e, f] = invertMatrix(matrix);
      // the overview has no size of its own: one canvas px is one CSS px
      const scale =
        layer.width / (parseFloat(layer.style.width) || layer.width);
      context.drawImage(
        layer,
        Math.floor((a * x + c * y + e) * scale),
        Math.floor((b * x + d * y + f) * scale),
        1,
        1,
        0,
        0,
        1,
        1,
      );
    }
    return context.getImageData(0, 0, 1, 1).data;
  }

  private moveScene(matrix: Matrix | null) {
    const { style } = this.mounted!.scene;
    this.moved = matrix;
    style.transform = matrix ? matrixToCSS(matrix) : "";
    // the stylesheet has `pixelated`, which makes a scaled picture blocky
    style.imageRendering = matrix ? "auto" : "";
  }

  private updateGround({
    appState,
    scale,
    renderConfig,
  }: LayeredSceneRenderConfig) {
    const { width, height, theme, viewBackgroundColor } = appState;
    const { renderGrid, renderDotGrid } = renderConfig;
    // Lines at full resolution on each step are what makes a phone stutter.
    // Softer lines are not noticed while they move.
    const gridScale =
      renderGrid && (appState.shouldCacheIgnoreZoom || this.isPanning())
        ? Math.min(scale, 1)
        : scale;

    const next: Record<string, unknown> = {
      width,
      height,
      theme,
      viewBackgroundColor,
      scale,
      gridScale,
      ...((renderGrid || renderDotGrid) && {
        zoom: appState.zoom.value,
        scrollX: appState.scrollX,
        scrollY: appState.scrollY,
        viewpointRotation: appState.viewpointRotation,
        flippedX: appState.viewpointFlip.horizontal,
        flippedY: appState.viewpointFlip.vertical,
        gridSize: appState.gridSize,
        gridStep: appState.gridStep,
        // the dots of a turned view show again when it ends
        isZooming: appState.shouldCacheIgnoreZoom,
      }),
      ...Object.fromEntries(
        GROUND_CONFIG_KEYS.map((key) => [key, renderConfig[key]]),
      ),
    };
    if (this.drawnGround && isShallowEqual(this.drawnGround, next)) {
      return;
    }
    this.drawnGround = next;
    this.mounted!.ground.update({ appState, scale, renderConfig }, gridScale);
  }

  private clearOverviewTimer() {
    if (this.overviewTimer) {
      this.overviewTimer.window.clearTimeout(this.overviewTimer.id);
      this.overviewTimer = null;
    }
  }

  /** Makes the overview when nothing was drawn for a moment. */
  private scheduleOverview(
    scene: LayeredSceneRenderConfig,
    isSameView: boolean,
  ) {
    const isSameContent =
      this.lastScene?.layers.content === scene.layers.content;
    this.lastScene = scene;
    if (this.overviewTimer && isSameView && isSameContent) {
      // e.g. a GIF, which would put it off forever
      return;
    }
    this.clearOverviewTimer();
    if (scene.appState.shouldCacheIgnoreZoom) {
      return;
    }
    this.startOverviewTimer(scene.canvas.ownerDocument.defaultView ?? window);
  }

  private startOverviewTimer(ownerWindow: Window) {
    this.overviewTimer = {
      window: ownerWindow,
      id: ownerWindow.setTimeout(() => {
        this.overviewTimer = null;
        if (this.options.isPointerDown()) {
          this.startOverviewTimer(ownerWindow);
          return;
        }
        const scene = this.lastScene!;
        const { overview } = this.mounted!;
        if (
          // else the next draw comes here again
          !scene.renderConfig.zoomRedraw?.hasPending() &&
          overview.isStale(scene)
        ) {
          try {
            overview.build(scene);
            if (overview.isPartial) {
              this.startOverviewTimer(ownerWindow);
            }
          } catch (error) {
            // no memory is left for its canvases, and a move works without it
            console.warn(error);
            overview.clear();
          }
        }
      }, OVERVIEW_DELAY),
    };
  }
}
