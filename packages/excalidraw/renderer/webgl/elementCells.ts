import {
  createPlaceholderEmbeddableLabel,
  elementWithCanvasCache,
  getBoundTextElement,
  drawSpoilerOverlay,
  getCanvasPadding,
  getElementAbsoluteCoords,
  getElementBounds,
  getSpoilerOverlay,
  getSelectorAlpha,
  getSpoilerOverlayKey,
  isEmbeddableElement,
  isIframeLikeElement,
  isImageElement,
  isImageSpoilerHidden,
  renderElement,
  resolveElementRenderState,
} from "@excalidraw/element";
import rough from "roughjs/bin/rough";

import type { Bounds } from "@excalidraw/common";
import type { ElementRenderState } from "@excalidraw/element";
import type {
  ExcalidrawElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import type { LayeredSceneRenderConfig } from "../../scene/types";
import type { NormalizedZoomValue } from "../../types";
import type { Atlas, Cell } from "./atlas";
import type { RoughCanvas } from "roughjs/bin/canvas";

/** A larger picture is cut into parts of this many px, and only those near the
 * view are drawn. So a stroke across the board is sharp at each zoom. */
const TILE = 510;
/** px around each part, so that a scaled picture does not take in its neighbour
 * in the atlas */
export const GUTTER = 1;

/** the picture of an element at one resolution */
type Raster = {
  /** device px for each unit of the scene */
  scale: number;
  columns: number;
  rows: number;
  /** size of all in px */
  width: number;
  height: number;
  /** null: nothing to see there */
  tiles: Map<number, Cell | null>;
};

export type Entry = {
  key: string;
  /** of the picture in the scene, without an offset */
  bounds: Bounds;
  rasters: Raster[];
  /** how long one part of it took the last time */
  ms: number;
};

export type CellQuad = {
  cell: Cell;
  /** in the scene */
  bounds: Bounds;
};

export type CellPicture = {
  quads: CellQuad[];
  /** false: something is missing in the view */
  isComplete: boolean;
  /** at the resolution of the view */
  isSharp: boolean;
};

/** the fields that change nothing in the picture */
const IGNORED = new Set([
  "x",
  "y",
  "version",
  "versionNonce",
  "updated",
  "index",
  "frameId",
  "groupIds",
  "boundElements",
  "opacity",
  "locked",
  "customData",
]);

const looks = new WeakMap<
  ExcalidrawElement,
  { version: number; key: string }
>();

const getLook = (element: ExcalidrawElement) => {
  const known = looks.get(element);
  if (known?.version === element.version) {
    return known.key;
  }
  const key = JSON.stringify(element, (name, value) =>
    IGNORED.has(name) ? undefined : value,
  );
  looks.set(element, { version: element.version, key });
  return key;
};

/** The label moves with its shape: the offset is that of the whole picture. */
const getTextState = (
  text: ExcalidrawElement,
  { elementsMap, allElementsMap, renderConfig }: LayeredSceneRenderConfig,
): ElementRenderState => ({
  ...resolveElementRenderState(text, elementsMap, renderConfig, allElementsMap),
  offset: { x: 0, y: 0 },
});

/** `Math.round`, but a tie goes the same way in each frame */
const roundPx = (value: number) => Math.round(value + 1e-6);

/**
 * The pictures in the atlas of all elements that are not images. The code that
 * draws them is the one of Canvas 2D: each picture is drawn once, on a small
 * canvas in normal memory, and goes to the atlas.
 *
 * Real geometry would need, for each kind: triangles for the outline of a
 * freehand stroke, curves of rough.js as strips with round joins, hachures as
 * lines, and a distance field for each letter.
 */
export class ElementCells {
  private entries = new Map<string, Entry>();
  private canvas: HTMLCanvasElement;
  private rc: RoughCanvas;
  /** changes when all pictures are out of date, e.g. with a new font */
  private epoch = 0;
  rasters = 0;
  /** spent on them */
  ms = 0;
  /** pictures in the view that found no room since the last reset */
  refused = 0;
  /** no room is left for what is only near the view */
  isFull = false;

  constructor(private readonly atlas: Atlas, document: Document) {
    this.canvas = document.createElement("canvas");
    this.canvas.getContext("2d", { willReadFrequently: true });
    this.rc = rough.canvas(this.canvas);
  }

  invalidate() {
    this.epoch++;
  }

  /** Call it when the element or anything around it changed. */
  prepare(
    element: NonDeletedExcalidrawElement,
    scene: LayeredSceneRenderConfig,
    { opacity }: ElementRenderState,
  ) {
    const text = getBoundTextElement(element, scene.allElementsMap);
    const overlay = getSpoilerOverlay(element, scene.renderConfig);
    const key = [
      this.epoch,
      scene.appState.theme,
      opacity,
      getLook(element),
      text && getLook(text),
      // a text that is edited is not drawn
      text && scene.elementsMap.has(text.id),
      text && getTextState(text, scene).opacity,
      getSelectorAlpha(element, scene.appState),
      text && getSelectorAlpha(text, scene.appState),
      // it is not always in the middle
      text && [text.x - element.x, text.y - element.y, text.opacity],
      // its cover can be there without a button
      isImageSpoilerHidden(element, scene.renderConfig.spoiler),
      overlay && getSpoilerOverlayKey(overlay),
      // the button keeps its size on screen
      overlay && scene.appState.zoom.value,
      isIframeLikeElement(element) &&
        scene.renderConfig.embedsValidationStatus.get(element.id),
    ].join("|");
    let entry = this.entries.get(element.id);
    if (entry?.key !== key) {
      // the old picture shows until there is a new one
      entry = {
        key,
        rasters: [],
        bounds: [0, 0, 0, 0],
        ms: entry?.ms ?? 0.5,
      };
      this.entries.set(element.id, entry);
    }
    entry.bounds = this.getBounds(element, scene);
    return entry;
  }

  /** px for each scene unit of the best picture, for the test page. 0: none */
  getScale(id: string) {
    const entry = this.entries.get(id);
    return entry
      ? Math.max(0, ...entry.rasters.map(({ scale }) => scale))
      : undefined;
  }

  /** What to draw for an element now. `draw`: may make what lacks. */
  get(
    entry: Entry,
    element: NonDeletedExcalidrawElement,
    scene: LayeredSceneRenderConfig,
    state: ElementRenderState,
    {
      scale,
      isExact,
      isNear,
      isInView,
      canDraw,
      snap,
      now,
    }: {
      scale: number;
      /** false: up to twice the resolution, or half of it, is good enough */
      isExact: boolean;
      isNear: (bounds: Bounds) => boolean;
      isInView: boolean;
      /** `isNew`: the element has no other picture to show */
      canDraw: (isNew: boolean) => boolean;
      /** puts the picture on whole px */
      snap: boolean;
      now: number;
    },
  ): CellPicture {
    const [x1, y1, x2, y2] = entry.bounds;
    const target = isExact ? scale : 2 ** Math.ceil(Math.log2(scale));

    let raster = entry.rasters.find((raster) => raster.scale === target);
    const isGoodEnough = (raster: Raster) =>
      // never stretched by much, and not so large that lines flicker
      raster.scale >= scale / 1.1 && raster.scale <= scale * 2.01;
    if (!raster && !isExact) {
      raster = entry.rasters.find(isGoodEnough);
    }
    if (!raster) {
      const width = Math.max(1, Math.ceil((x2 - x1) * target));
      const height = Math.max(1, Math.ceil((y2 - y1) * target));
      raster = {
        scale: target,
        width,
        height,
        columns: Math.ceil(width / TILE),
        rows: Math.ceil(height / TILE),
        tiles: new Map(),
      };
      entry.rasters.push(raster);
    }

    const { offset } = state;
    const place = (raster: Raster, isSnapped: boolean) => {
      const { scale } = raster;
      const x = x1 + offset.x;
      const y = y1 + offset.y;
      return isSnapped
        ? { x: roundPx(x * scale) / scale, y: roundPx(y * scale) / scale }
        : { x, y };
    };
    const collect = (
      raster: Raster,
      canDraw: (isNew: boolean) => boolean,
      isWanted: boolean,
    ) => {
      const origin = place(raster, snap && raster.scale === scale);
      const quads: CellQuad[] = [];
      let isComplete = true;
      for (let row = 0; row < raster.rows; row++) {
        for (let column = 0; column < raster.columns; column++) {
          const left = column * TILE;
          const top = row * TILE;
          const right = Math.min(raster.width, left + TILE);
          const bottom = Math.min(raster.height, top + TILE);
          const bounds: Bounds = [
            origin.x + left / raster.scale,
            origin.y + top / raster.scale,
            origin.x + right / raster.scale,
            origin.y + bottom / raster.scale,
          ];
          if (raster.columns * raster.rows > 1 && !isNear(bounds)) {
            continue;
          }
          const index = row * raster.columns + column;
          let cell = raster.tiles.get(index);
          if (cell === null) {
            continue;
          }
          if (!cell?.isAlive) {
            const before = this.ms;
            const drawn = canDraw(entry.rasters.length === 1)
              ? this.draw(element, scene, state, raster, {
                  x: x1 + left / raster.scale,
                  y: y1 + top / raster.scale,
                  width: right - left,
                  height: bottom - top,
                  now,
                  isInView,
                })
              : undefined;
            if (this.ms > before) {
              entry.ms = this.ms - before;
            }
            if (drawn === null) {
              raster.tiles.set(index, null);
              continue;
            }
            if (!drawn) {
              raster.tiles.delete(index);
              isComplete = false;
              continue;
            }
            cell = drawn;
            raster.tiles.set(index, cell);
          }
          this.atlas.use(cell, now, isWanted);
          quads.push({ cell, bounds });
        }
      }
      return { quads, isComplete };
    };

    const result = collect(raster, canDraw, isInView);
    if (result.isComplete) {
      if (isExact && entry.rasters.length > 2) {
        // the one before it is of use for the next zoom, and the smallest one
        // shows all of an element that is much larger than the view
        const smallest = entry.rasters.reduce((a, b) =>
          a.scale <= b.scale ? a : b,
        );
        entry.rasters = entry.rasters.filter(
          (other, index) =>
            other === smallest || index >= entry.rasters.length - 2,
        );
      }
      return {
        ...result,
        isSharp: raster.scale === scale || (!isExact && isGoodEnough(raster)),
      };
    }
    // another resolution, which shows stretched
    let best = result;
    for (const other of [...entry.rasters].reverse()) {
      if (other !== raster) {
        const stretched = collect(other, () => false, false);
        if (stretched.isComplete) {
          return { ...stretched, isSharp: false };
        }
        if (stretched.quads.length > best.quads.length) {
          best = stretched;
        }
      }
    }
    return { ...best, isSharp: false };
  }

  /** Of the picture in the scene, with the room around the element that the
   * canvas of an element has. */
  private getBounds(
    element: NonDeletedExcalidrawElement,
    { allElementsMap, renderConfig }: LayeredSceneRenderConfig,
  ): Bounds {
    const padding = getCanvasPadding(element) / renderConfig.scale;
    let [x1, y1, x2, y2] = element.angle
      ? getElementBounds(element, allElementsMap)
      : getElementAbsoluteCoords(element, allElementsMap);
    const text = getBoundTextElement(element, allElementsMap);
    if (text) {
      const bounds = getElementBounds(text, allElementsMap);
      x1 = Math.min(x1, bounds[0]);
      y1 = Math.min(y1, bounds[1]);
      x2 = Math.max(x2, bounds[2]);
      y2 = Math.max(y2, bounds[3]);
    }
    return [x1 - padding, y1 - padding, x2 + padding, y2 + padding];
  }

  /** null when nothing is there, `undefined` when the atlas has no room */
  private draw(
    element: NonDeletedExcalidrawElement,
    scene: LayeredSceneRenderConfig,
    state: ElementRenderState,
    { scale, columns, rows }: Raster,
    {
      x,
      y,
      width,
      height,
      now,
      isInView,
    }: {
      x: number;
      y: number;
      width: number;
      height: number;
      now: number;
      isInView: boolean;
    },
  ) {
    const cell = this.atlas.reserve(
      width + 2 * GUTTER,
      height + 2 * GUTTER,
      now,
      isInView,
    );
    if (!cell) {
      this.isFull = true;
      this.refused += isInView ? 1 : 0;
      return undefined;
    }
    const start = performance.now();
    const { canvas } = this;
    // clears it too
    canvas.width = width + 2 * GUTTER;
    canvas.height = height + 2 * GUTTER;
    const context = canvas.getContext("2d", { willReadFrequently: true })!;
    context.setTransform(
      scale,
      0,
      0,
      scale,
      GUTTER - x * scale,
      GUTTER - y * scale,
    );
    const { elementsMap, allElementsMap } = scene;
    const appState = {
      ...scene.appState,
      scrollX: 0,
      scrollY: 0,
      zoom: { value: (scale / scene.scale) as NormalizedZoomValue },
      shouldCacheIgnoreZoom: false,
    };
    const renderConfig: typeof scene.renderConfig = {
      ...scene.renderConfig,
      // an image comes here only for its cover or its placeholder
      imageCache: new Map(),
      zoomRedraw: null,
      getMissingBitmapMode: () => "direct",
    };
    const paint = (
      element: NonDeletedExcalidrawElement,
      state: ElementRenderState,
    ) => {
      // that of the canvas for new elements, which would be drawn in its place
      elementWithCanvasCache.remove(element);
      renderElement(
        element,
        elementsMap,
        allElementsMap,
        this.rc,
        context,
        renderConfig,
        appState,
        state,
      );
    };
    const here = { ...state, offset: { x: 0, y: 0 } };
    paint(element, here);
    const text = getBoundTextElement(element, elementsMap);
    if (text) {
      paint(text, getTextState(text, scene));
    }
    if (
      isEmbeddableElement(element) &&
      renderConfig.embedsValidationStatus.get(element.id) !== true
    ) {
      paint(
        {
          ...createPlaceholderEmbeddableLabel(
            element,
            renderConfig.renderEnvironment,
          ),
          id: element.id,
          frameId: element.frameId,
        },
        here,
      );
    }
    const overlay = getSpoilerOverlay(element, scene.renderConfig);
    if (overlay && isImageElement(element)) {
      context.save();
      context.translate(
        element.x + element.width / 2,
        element.y + element.height / 2,
      );
      context.rotate(element.angle);
      if (overlay.flipped) {
        context.scale(element.scale[0], element.scale[1]);
      }
      context.translate(-element.width / 2, -element.height / 2);
      context.globalAlpha = state.opacity;
      drawSpoilerOverlay(element, context, {
        zoom: appState.zoom.value,
        label: overlay.label,
        hovered: overlay.hovered,
        flipped: overlay.flipped,
        view: overlay.view,
      });
      context.restore();
    }
    this.rasters++;
    if (columns * rows > 1) {
      const { data } = context.getImageData(0, 0, canvas.width, canvas.height);
      if (!new Uint32Array(data.buffer).some((pixel) => pixel !== 0)) {
        this.atlas.release(cell);
        this.ms += performance.now() - start;
        return null;
      }
    }
    this.atlas.fill(cell, canvas);
    this.ms += performance.now() - start;
    return cell;
  }

  /** forgets the elements that are gone */
  keep(ids: ReadonlyMap<string, unknown>) {
    if (this.entries.size > ids.size * 1.5 + 100) {
      for (const id of this.entries.keys()) {
        if (!ids.has(id)) {
          this.entries.delete(id);
        }
      }
    }
  }

  destroy() {
    this.entries.clear();
    this.canvas.width = 0;
  }
}
