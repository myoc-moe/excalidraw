import { lastEditor } from "@excalidraw/excalidraw/renderer/sceneBackend";

import type App from "@excalidraw/excalidraw/components/App";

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
