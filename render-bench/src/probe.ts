import { sceneCoordsToViewportCoords } from "@excalidraw/common";
import { elementWithCanvasCache } from "@excalidraw/element";

import { lastEditor } from "@excalidraw/excalidraw/renderer/sceneBackend";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import type App from "@excalidraw/excalidraw/components/App";

import type { Board } from "./board";

/** Counts the size of every canvas that the garbage collector has not taken. */
const canvases = new Set<WeakRef<HTMLCanvasElement | OffscreenCanvas>>();

export const watchCanvases = () => {
  const { createElement } = Document.prototype;
  Document.prototype.createElement = function (
    this: Document,
    name: string,
    ...rest: any[]
  ) {
    const element = (createElement as any).call(this, name, ...rest);
    if (String(name).toLowerCase() === "canvas") {
      canvases.add(new WeakRef(element));
    }
    return element;
  } as typeof createElement;
  if (typeof OffscreenCanvas !== "undefined") {
    const Original = OffscreenCanvas;
    window.OffscreenCanvas = class extends Original {
      constructor(width: number, height: number) {
        super(width, height);
        canvases.add(new WeakRef(this));
      }
    };
  }
};

const getCanvasBytes = () => {
  let bytes = 0;
  let count = 0;
  for (const ref of canvases) {
    const canvas = ref.deref();
    if (!canvas) {
      canvases.delete(ref);
    } else if (canvas.width && canvas.height) {
      bytes += canvas.width * canvas.height * 4;
      count++;
    }
  }
  return { bytes, count };
};

/** private parts of the editor that the page reads */
type Internals = Omit<App, "zoomRedraw" | "lateImages"> & {
  zoomRedraw: {
    pending: Set<unknown>;
    reducedImages: { bytes: number } | null;
  };
  lateImages: {
    loading: Map<string, unknown>;
    originals: Map<string, { bytes: number }>;
  };
};

export const getApp = () => lastEditor.app as unknown as Internals;

/** draws of the scene by Canvas 2D */
let canvasDraws = 0;

/** Call it once for each editor that mounts. */
export const watchDraws = () => {
  const { canvasLayers } = getApp();
  const update = canvasLayers.update.bind(canvasLayers);
  canvasDraws = 0;
  canvasLayers.update = (scene) => {
    const drawing = update(scene);
    if (drawing) {
      canvasDraws++;
    }
    return drawing;
  };
};

export const getDraws = () => {
  const { backend } = getApp().canvasLayers;
  return backend ? backend.getStats().draws : canvasDraws;
};

/** images in the view that show only a placeholder or a soft picture */
export const getWaiting = () => {
  const app = getApp();
  const stats = app.canvasLayers.backend?.getStats();
  return stats
    ? { missing: stats.missing, pending: stats.pending }
    : {
        missing: 0,
        pending: app.zoomRedraw.pending.size + app.lateImages.loading.size,
      };
};

/** private parts of the layers of Canvas 2D */
type Layers = {
  drawn: { elements: ReadonlySet<unknown>; zoom: number } | null;
  moved: readonly number[] | null;
  mounted: { overview: { moved: readonly number[] | null } } | null;
};

/** How much the drawing of Canvas 2D is stretched now. 0: the element is not in
 * it, and nothing else shows it. */
const getLayerSharpness = (element: ExcalidrawElement) => {
  const layers = getApp().canvasLayers as unknown as Layers;
  const getScale = ([a, b]: readonly number[]) => Math.hypot(a, b);
  if (layers.drawn?.elements.has(element)) {
    return layers.moved ? Math.min(1, 1 / getScale(layers.moved)) : 1;
  }
  const overview = layers.mounted?.overview.moved;
  return overview ? Math.min(1, 1 / getScale(overview) / devicePixelRatio) : 0;
};

/**
 * How many px the picture of an element has now for each one that it needs: 1 is
 * sharp, 0 is missing. The same measure for each renderer, from what is on the
 * screen and not from what the renderer calls sharp. `undefined` when it is not
 * known.
 */
const getSharpness = (
  element: ExcalidrawElement,
  { sizes, spoilerIds }: Board,
): number | undefined => {
  const app = getApp();
  const { backend } = app.canvasLayers;
  const zoom = app.state.zoom.value * devicePixelRatio;
  if (element.type === "frame" || element.type === "embeddable") {
    return undefined;
  }
  if (element.type !== "image") {
    if (backend) {
      return backend.getSharpness?.(element);
    }
    const bitmap = elementWithCanvasCache.get(element);
    return bitmap
      ? Math.min(
          (bitmap.scale * bitmap.deviceScale) / zoom,
          getLayerSharpness(element),
        )
      : 0;
  }
  if (
    !element.fileId ||
    element.gifPlayback ||
    spoilerIds.includes(element.fileId)
  ) {
    return undefined;
  }
  const { crop, fileId } = element;
  const inScene = Math.max(
    element.width / (crop ? crop.width / crop.naturalWidth : 1),
    element.height / (crop ? crop.height / crop.naturalHeight : 1),
  );
  const needed = Math.min(inScene * zoom, sizes.get(fileId) ?? Infinity);
  if (backend) {
    return (backend.getPictureSize?.(fileId) ?? 0) / needed;
  }
  const image = app.imageCache.get(fileId)?.image;
  if (!image || image instanceof Promise) {
    return 0;
  }
  let size = Math.max(image.naturalWidth, image.naturalHeight);
  const bitmap = elementWithCanvasCache.get(element);
  if (bitmap) {
    size = Math.min(size, inScene * bitmap.scale * bitmap.deviceScale);
  }
  return Math.min(size / needed, getLayerSharpness(element));
};

/** Whether an image in the view is blurry to the eye: its picture has less than
 * half of the px that it needs, and the file has more. */
export const hasBlurryImage = (board: Board) =>
  getApp().visibleElements.some(
    (element) =>
      element.type === "image" && (getSharpness(element, board) ?? 1) < 0.5,
  );

/** How much of the detail is missing in the view: 0 when each image has all the
 * px that it needs, 1 when none has any. */
export const getBlur = (board: Board) => {
  const all = getApp().visibleElements.flatMap((element) => {
    const sharpness =
      element.type === "image" ? getSharpness(element, board) : undefined;
    // up to a tenth larger still looks sharp
    return sharpness === undefined ? [] : [Math.min(1, sharpness * 1.1)];
  });
  return all.length
    ? all.reduce((sum, sharpness) => sum + 1 - sharpness, 0) / all.length
    : 0;
};

/** Shares of the area of all elements in the view. */
export const getLook = (board: Board) => {
  const app = getApp();
  const { width, height, offsetLeft, offsetTop } = app.state;
  let all = 0;
  let blurry = 0;
  let missing = 0;
  for (const element of app.visibleElements) {
    const sharpness = getSharpness(element, board);
    if (sharpness === undefined) {
      continue;
    }
    const { x, y } = sceneCoordsToViewportCoords(
      { sceneX: element.x, sceneY: element.y },
      app.state,
    );
    const zoom = app.state.zoom.value;
    const left = Math.max(0, x - offsetLeft);
    const top = Math.max(0, y - offsetTop);
    const right = Math.min(width, x - offsetLeft + element.width * zoom);
    const bottom = Math.min(height, y - offsetTop + element.height * zoom);
    const area = Math.max(0, right - left) * Math.max(0, bottom - top);
    all += area;
    // the eye sees it from about here on
    blurry += sharpness > 0 && sharpness < 0.7 ? area : 0;
    missing += sharpness === 0 ? area : 0;
  }
  return all
    ? { blurry: blurry / all, missing: missing / all }
    : { blurry: 0, missing: 0 };
};

export type Memory = {
  /** MB */
  textures: number;
  canvases: number;
  canvasCount: number;
  bitmaps: number;
  /** files of originals that an `<img>` holds */
  originals: number;
  heap: number | null;
  /** textures + canvases + bitmaps */
  pictures: number;
};

const MB = 1024 * 1024;

export const getMemory = (): Memory => {
  const app = getApp();
  const stats = app.canvasLayers.backend?.getStats();
  const { bytes, count } = getCanvasBytes();
  const textures = (stats?.textureBytes ?? 0) / MB;
  const bitmaps =
    (stats ? stats.bitmapBytes : app.zoomRedraw.reducedImages?.bytes ?? 0) / MB;
  let originals = 0;
  for (const original of app.lateImages.originals.values()) {
    originals += original.bytes / MB;
  }
  const heap = (performance as any).memory?.usedJSHeapSize;
  return {
    textures,
    canvases: bytes / MB,
    canvasCount: count,
    bitmaps,
    originals,
    heap: heap ? heap / MB : null,
    pictures: textures + bytes / MB + bitmaps,
  };
};
