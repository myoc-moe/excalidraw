import { elementWithCanvasCache } from "@excalidraw/element";
import { lastEditor } from "@excalidraw/excalidraw/renderer/sceneBackend";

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

/**
 * Whether an image in the view is blurry to the eye: its picture has less than
 * half of the px that it needs, and the file has more. The same measure for each
 * renderer. Canvas 2D can also move an older drawing, where a part of the view is
 * empty. That is not counted.
 */
export const hasBlurryImage = (board: Board) =>
  getSharpness(board).some((sharpness) => sharpness < 0.5);

/** How much of the detail is missing in the view: 0 when each image has all the
 * px that it needs, 1 when none has any. */
export const getBlur = (board: Board) => {
  const all = getSharpness(board);
  return all.length
    ? all.reduce((sum, sharpness) => sum + 1 - sharpness, 0) / all.length
    : 0;
};

/** for each image in the view, the share of the px that it needs, up to 1 */
const getSharpness = ({ sizes, spoilerIds }: Board) => {
  const app = getApp();
  const { backend } = app.canvasLayers;
  const zoom = app.state.zoom.value * devicePixelRatio;
  return app.visibleElements.flatMap((element) => {
    if (
      element.type !== "image" ||
      !element.fileId ||
      element.gifPlayback ||
      spoilerIds.includes(element.fileId)
    ) {
      return [];
    }
    const { crop, fileId } = element;
    const inScene = Math.max(
      element.width / (crop ? crop.width / crop.naturalWidth : 1),
      element.height / (crop ? crop.height / crop.naturalHeight : 1),
    );
    const needed = Math.min(inScene * zoom, sizes.get(fileId) ?? Infinity);
    let size: number;
    if (backend) {
      size = backend.getPictureSize?.(fileId) ?? 0;
    } else {
      const image = app.imageCache.get(fileId)?.image;
      size =
        image && !(image instanceof Promise)
          ? Math.max(image.naturalWidth, image.naturalHeight)
          : 0;
      const bitmap = elementWithCanvasCache.get(element);
      if (bitmap) {
        size = Math.min(size, inScene * bitmap.scale * bitmap.deviceScale);
      }
    }
    // up to a tenth larger still looks sharp
    return [Math.min(1, (size * 1.1) / needed)];
  });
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
