import rough from "roughjs/bin/rough";

import {
  elementWithCanvasCache,
  getElementBounds,
  getElementRenderOffset,
  getLoadedThumbnail,
  isImageElement,
} from "@excalidraw/element";

import type { Bounds } from "@excalidraw/common";
import type { NonDeletedExcalidrawElement } from "@excalidraw/element/types";

import { renderSceneElements } from "./staticScene";
import {
  createGrownViewTest,
  getViewBounds,
  invertMatrix,
  isBoxInside,
  matrixToCSS,
  multiplyMatrices,
} from "./viewMatrix";

import type { Matrix } from "./viewMatrix";
import type { LayeredSceneRenderConfig } from "../scene/types";

/** longest side, in px */
const OVERVIEW_SIZE = 1536;
/** On a board larger than this many views, the overview shows only the part
 * around the view, else it is too soft to be of use. */
const MAX_VIEWS = 8;
/** how far a zoom out must be able to go before the overview is made again */
const MIN_VIEWS = 4;
/** strokes and shadows can lie outside the bounds of an element */
const MARGIN = 50;
/** Shapes and texts without a bitmap are drawn directly during this time, in
 * ms. The rest is left out. */
const DIRECT_DRAW_BUDGET = 30;
/** How many thumbnails it draws that it did not draw before. The browser can have
 * to decode them, after the call that draws them, so a time limit does not hold.
 * The others follow when it is made again. */
const MAX_NEW_THUMBNAILS = 40;
/** The drawn view and the overview overlap by this many overview px. With
 * none, a thin line shows between them. */
const CUT_OVERLAP = 1.5;

/** What the static canvas shows. */
export type DrawnView = Readonly<{
  matrix: Matrix;
  width: number;
  height: number;
}>;

export const growBounds = (
  [x1, y1, x2, y2]: Bounds,
  factor: number,
): Bounds => {
  const dx = ((x2 - x1) * (factor - 1)) / 2;
  const dy = ((y2 - y1) * (factor - 1)) / 2;
  return [x1 - dx, y1 - dy, x2 + dx, y2 + dy];
};

export const contains = (outer: Bounds, inner: Bounds) =>
  outer[0] <= inner[0] &&
  outer[1] <= inner[1] &&
  outer[2] >= inner[2] &&
  outer[3] >= inner[3];

/** the bounds of the element where it shows, which a host can shift */
export const getShownBounds = (
  element: NonDeletedExcalidrawElement,
  {
    elementsMap,
    allElementsMap,
    renderConfig,
  }: Pick<
    LayeredSceneRenderConfig,
    "elementsMap" | "allElementsMap" | "renderConfig"
  >,
): Bounds => {
  const [x1, y1, x2, y2] = getElementBounds(element, elementsMap);
  const { x, y } = getElementRenderOffset(
    element,
    allElementsMap,
    renderConfig.elementRenderOverrides,
  ) ?? { x: 0, y: 0 };
  return [x1 + x, y1 + y, x2 + x, y2 + y];
};

export const overlaps = (a: Bounds, b: Bounds) =>
  a[0] <= b[2] && a[1] <= b[3] && a[2] >= b[0] && a[3] >= b[1];

/** whether the drawing shows all of some bounds in the scene */
const isInDrawing = (
  [x1, y1, x2, y2]: Bounds,
  { matrix, width, height }: DrawnView,
) =>
  isBoxInside(
    // the bounds as a transform of the box of the drawing
    multiplyMatrices(matrix, [
      (x2 - x1) / width,
      0,
      0,
      (y2 - y1) / height,
      x1,
      y1,
    ]),
    { width, height },
  );

const getLongestSide = ([x1, y1, x2, y2]: Bounds) => Math.max(x2 - x1, y2 - y1);

/** The part of the board to show, or null when the view is far from it. */
export const getOverviewArea = (
  board: Bounds,
  view: Bounds,
  views = MAX_VIEWS,
): Bounds | null => {
  if (getLongestSide(board) <= getLongestSide(view) * MAX_VIEWS) {
    return board;
  }
  const around = growBounds(view, views);
  const x1 = Math.max(board[0], around[0]);
  const y1 = Math.max(board[1], around[1]);
  const x2 = Math.min(board[2], around[2]);
  const y2 = Math.min(board[3], around[3]);
  return x1 < x2 && y1 < y2 ? [x1, y1, x2, y2] : null;
};

/**
 * MyOC: a small picture of the board, for the edges that a zoom out uncovers
 * before the scene is drawn again.
 *
 * It takes the bitmaps that the elements have already. An image without one is
 * a placeholder, so no large image is ever decoded for it. A board with many
 * thumbnails takes more than one go.
 */
export class Overview {
  readonly canvas: HTMLCanvasElement;
  /** the picture without the hole that `canvas` has where the scene is */
  private readonly master: HTMLCanvasElement;
  private picture: {
    content: number;
    board: Bounds;
    /** null when it is empty, because the view is far from the board */
    area: Bounds | null;
    /** px for each scene unit */
    scale: number;
    /** elements that had no bitmap and are not in it, or as a placeholder */
    missing: ReadonlySet<NonDeletedExcalidrawElement>;
  } | null = null;
  /** whether thumbnails are left for the next go */
  isPartial = false;
  private drawnThumbnails = new WeakSet<HTMLImageElement>();
  private cutView: DrawnView | null = null;
  /** where CSS moved it to, or null while it is hidden */
  moved: Matrix | null = null;

  constructor(document: Document) {
    this.canvas = document.createElement("canvas");
    this.master = document.createElement("canvas");
    this.canvas.style.imageRendering = "auto";
    this.canvas.style.transformOrigin = "0 0";
    this.clear();
  }

  clear() {
    this.picture = null;
    this.isPartial = false;
    this.cutView = null;
    this.hide();
    for (const canvas of [this.canvas, this.master]) {
      // frees the memory
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  isStale({ layers, visibleElements, appState }: LayeredSceneRenderConfig) {
    const { picture } = this;
    if (!picture || picture.content !== layers.content || this.isPartial) {
      return true;
    }
    if (
      picture.missing.size &&
      visibleElements.some(
        (element) =>
          picture.missing.has(element) && elementWithCanvasCache.has(element),
      )
    ) {
      return true;
    }
    const view = getViewBounds(appState);
    const needed = getOverviewArea(picture.board, view, MIN_VIEWS);
    const ideal = getOverviewArea(picture.board, view);
    if (!needed || !ideal) {
      return false;
    }
    const { area } = picture;
    return (
      !area ||
      !contains(area, needed) ||
      getLongestSide(area) > 2 * getLongestSide(ideal)
    );
  }

  build(scene: LayeredSceneRenderConfig) {
    const { layers, elementsMap, appState, renderConfig } = scene;
    const start = performance.now();
    this.clear();
    let [x1, y1, x2, y2] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const element of elementsMap.values()) {
      const shown = getShownBounds(element, scene);
      x1 = Math.min(x1, shown[0]);
      y1 = Math.min(y1, shown[1]);
      x2 = Math.max(x2, shown[2]);
      y2 = Math.max(y2, shown[3]);
    }
    const board: Bounds = [x1 - MARGIN, y1 - MARGIN, x2 + MARGIN, y2 + MARGIN];
    const area = elementsMap.size
      ? getOverviewArea(board, getViewBounds(appState))
      : null;
    const scale = area ? OVERVIEW_SIZE / getLongestSide(area) : 1;
    const missing = new Set<NonDeletedExcalidrawElement>();
    this.picture = { content: layers.content, board, area, scale, missing };
    if (!area) {
      return;
    }

    let newThumbnails = 0;
    const elements: NonDeletedExcalidrawElement[] = [];
    for (const element of elementsMap.values()) {
      if (overlaps(getShownBounds(element, scene), area)) {
        elements.push(element);
      }
    }

    for (const canvas of [this.canvas, this.master]) {
      // a strip of a board can be thinner than a pixel, and a canvas with no
      // width cannot be drawn
      canvas.width = Math.max(1, Math.round((area[2] - area[0]) * scale));
      canvas.height = Math.max(1, Math.round((area[3] - area[1]) * scale));
    }
    const context = this.master.getContext("2d")!;
    context.scale(scale, scale);
    renderSceneElements(context, {
      ...scene,
      // it draws on its own canvas, not on `context`
      rc: rough.canvas(this.master),
      visibleElements: elements,
      appState: {
        ...appState,
        scrollX: -area[0],
        scrollY: -area[1],
        // takes a bitmap of any zoom level, and does not snap it to pixels
        shouldCacheIgnoreZoom: true,
        // the crop editor draws the whole image next to the bitmap
        croppingElementId: null,
      },
      renderConfig: {
        ...renderConfig,
        getMissingBitmapMode: (element) => {
          if (isImageElement(element)) {
            const thumbnail = getLoadedThumbnail(
              renderConfig.imageCache.get(element.fileId!),
            );
            if (thumbnail && this.drawnThumbnails.has(thumbnail)) {
              return "direct";
            }
            if (thumbnail && newThumbnails < MAX_NEW_THUMBNAILS) {
              newThumbnails++;
              this.drawnThumbnails.add(thumbnail);
              return "direct";
            }
            this.isPartial ||= !!thumbnail;
          } else if (performance.now() - start < DIRECT_DRAW_BUDGET) {
            return "direct";
          }
          missing.add(element);
          return "withhold";
        },
        zoomRedraw: null,
      },
    });
  }

  /** whether it shows no element, or only the placeholder of an image */
  isMissing(element: NonDeletedExcalidrawElement) {
    return !this.picture || this.picture.missing.has(element);
  }

  /** Whether it can fill all that a view with `growth` times the size shows of
   * the board outside of the last drawing. */
  covers(growth: number, drawn: DrawnView, scene: LayeredSceneRenderConfig) {
    const { picture } = this;
    const { appState, renderConfig } = scene;
    if (picture?.content !== scene.layers.content) {
      return false;
    }
    const { area, board } = picture;
    const view = growBounds(getViewBounds(appState), growth);
    const x1 = Math.max(view[0], board[0]);
    const y1 = Math.max(view[1], board[1]);
    const x2 = Math.min(view[2], board[2]);
    const y2 = Math.min(view[3], board[3]);
    if (x1 >= x2 || y1 >= y2) {
      // nothing of the board
      return true;
    }
    if (!area || !contains(area, [x1, y1, x2, y2])) {
      return false;
    }
    const isShown = createGrownViewTest(appState, growth);
    for (const element of picture.missing) {
      const bounds = getShownBounds(element, scene);
      if (
        isShown(bounds) &&
        !isInDrawing(bounds, drawn) &&
        // the scene would show the same placeholder
        !renderConfig.zoomRedraw?.isNewImage(
          element,
          renderConfig,
          appState.zoom.value,
        )
      ) {
        return false;
      }
    }
    return true;
  }

  /** Shows it around the scene, which was drawn at `drawn` and is moved to
   * `view`. */
  show(view: Matrix, drawn: DrawnView, content: number) {
    const { picture } = this;
    if (!picture?.area || picture.content !== content) {
      this.hide();
      return;
    }
    const { area, scale } = picture;
    const toOverview: Matrix = [
      scale,
      0,
      0,
      scale,
      -area[0] * scale,
      -area[1] * scale,
    ];
    if (this.cutView !== drawn) {
      this.cutView = drawn;
      this.cut(multiplyMatrices(toOverview, invertMatrix(drawn.matrix)), drawn);
    }
    this.moved = multiplyMatrices(view, invertMatrix(toOverview));
    this.canvas.style.transform = matrixToCSS(this.moved);
    this.canvas.style.visibility = "visible";
  }

  hide() {
    this.moved = null;
    this.canvas.style.visibility = "hidden";
  }

  /** Clears the part that the scene covers. Drawn twice, a semi-transparent
   * element or the soft edge of a text would show too strong. */
  private cut(viewToOverview: Matrix, { width, height }: DrawnView) {
    const context = this.canvas.getContext("2d")!;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, this.canvas.width, this.canvas.height);
    context.drawImage(this.master, 0, 0);
    const [a, b] = viewToOverview;
    const overlap = CUT_OVERLAP / Math.hypot(a, b);
    if (width > 2 * overlap && height > 2 * overlap) {
      context.setTransform(...viewToOverview);
      context.clearRect(
        overlap,
        overlap,
        width - 2 * overlap,
        height - 2 * overlap,
      );
    }
  }
}
