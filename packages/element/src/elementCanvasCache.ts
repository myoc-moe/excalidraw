import { isAndroid, isIOS } from "@excalidraw/common";

import type { ExcalidrawElementWithCanvas } from "./renderElement";
import type { ExcalidrawElement } from "./types";

/**
 * WebKit limits the total size of the canvases of a page. Above it, a new
 * canvas stays empty or throws, so photos disappear. iPads and phones have the
 * lowest limit.
 */
export const ELEMENT_CANVASES_MAX_BYTES =
  (isIOS || isAndroid ? 128 : 512) * 1024 * 1024;

/**
 * Largest canvas of one image, in pixels. A photo of 12 megapixels has not much
 * more detail to show, and four of them on screen stay within the limit above.
 * Not set: the limit of any canvas.
 */
export const IMAGE_CANVAS_MAX_PIXELS =
  isIOS || isAndroid ? 8 * 1024 * 1024 : undefined;

/** longest side of what stays of a dropped canvas, in px (at most 64 KB) */
export const STAND_IN_SIZE = 128;

const getByteLength = ({ width, height }: HTMLCanvasElement) =>
  width * height * 4;

/** Frees the memory now. Else it waits for the garbage collector. */
export const freeCanvas = (canvas: HTMLCanvasElement) => {
  canvas.width = 0;
  canvas.height = 0;
};

type CacheRecord = {
  entry: ExcalidrawElementWithCanvas;
  /** number of the last draw that had the element on screen */
  lastDraw: number;
  /** null for a canvas that is too small to shrink */
  ref: WeakRef<CacheRecord> | null;
};

/**
 * MyOC: the canvas of each element, with a limit on their total size. Above it,
 * the canvases that are off screen shrink to a small stand-in, the least
 * recently drawn first. A stand-in counts as a canvas of another zoom level, so
 * it is drawn stretched until the element has a sharp canvas again, as after a
 * zoom.
 */
class ElementCanvasCache {
  private records = new WeakMap<ExcalidrawElement, CacheRecord>();
  /** The canvases that can shrink. Weak, because an element that is gone must
   * not keep its canvas. */
  private large = new Set<WeakRef<CacheRecord>>();
  /** Size of the large canvases. Can be too high, because it still counts
   * those that the garbage collector took since the last trim. */
  private bytes = 0;
  private trimAbove = ELEMENT_CANVASES_MAX_BYTES;
  /** number of the current draw of a scene */
  private draw = 0;

  get(element: ExcalidrawElement) {
    return this.records.get(element)?.entry;
  }

  has(element: ExcalidrawElement) {
    return this.records.has(element);
  }

  set(element: ExcalidrawElement, entry: ExcalidrawElementWithCanvas) {
    this.delete(element);
    const record: CacheRecord = { entry, lastDraw: this.draw, ref: null };
    this.records.set(element, record);
    if (Math.max(entry.canvas.width, entry.canvas.height) > STAND_IN_SIZE) {
      record.ref = new WeakRef(record);
      this.large.add(record.ref);
      this.bytes += getByteLength(entry.canvas);
      if (this.bytes > this.trimAbove) {
        this.trim();
      }
    }
  }

  delete(element: ExcalidrawElement) {
    const record = this.records.get(element);
    if (record) {
      this.records.delete(element);
      this.forget(record);
      freeCanvas(record.entry.canvas);
    }
  }

  /** stops counting a large canvas */
  private forget(record: CacheRecord) {
    if (record.ref) {
      this.large.delete(record.ref);
      this.bytes -= getByteLength(record.entry.canvas);
      record.ref = null;
    }
  }

  /** Call it before each draw of a scene. The canvases of these elements stay
   * until the next draw. */
  startDraw(visibleElements: readonly ExcalidrawElement[]) {
    this.draw++;
    for (const element of visibleElements) {
      const record = this.records.get(element);
      if (record) {
        record.lastDraw = this.draw;
      }
    }
    if (this.bytes > ELEMENT_CANVASES_MAX_BYTES) {
      this.trim();
    }
  }

  private trim() {
    this.bytes = 0;
    const offScreen: CacheRecord[] = [];
    for (const ref of this.large) {
      const record = ref.deref();
      if (!record) {
        this.large.delete(ref);
        continue;
      }
      this.bytes += getByteLength(record.entry.canvas);
      if (record.lastDraw !== this.draw) {
        offScreen.push(record);
      }
    }
    offScreen.sort((a, b) => a.lastDraw - b.lastDraw);
    for (const record of offScreen) {
      if (this.bytes <= ELEMENT_CANVASES_MAX_BYTES) {
        break;
      }
      this.forget(record);
      this.shrink(record.entry);
    }
    // When what is on screen is above the limit, a trim for each new canvas
    // would be slow.
    this.trimAbove = Math.max(
      ELEMENT_CANVASES_MAX_BYTES,
      this.bytes + ELEMENT_CANVASES_MAX_BYTES / 16,
    );
  }

  private shrink(entry: ExcalidrawElementWithCanvas) {
    const { canvas, environment } = entry;
    const ratio = STAND_IN_SIZE / Math.max(canvas.width, canvas.height);
    const width = canvas.width * ratio;
    const height = canvas.height * ratio;
    const standIn = environment.createCanvas();
    standIn.width = Math.ceil(width);
    standIn.height = Math.ceil(height);
    const context = standIn.getContext("2d");
    if (!context) {
      // no memory is left for a canvas
      this.records.delete(entry.element);
      freeCanvas(canvas);
      return;
    }
    context.imageSmoothingQuality = "medium";
    context.drawImage(canvas, 0, 0, width, height);
    freeCanvas(canvas);
    entry.canvas = standIn;
    entry.scale *= ratio;
    // of no zoom level
    entry.zoomValue = 0 as ExcalidrawElementWithCanvas["zoomValue"];
  }
}

export const elementWithCanvasCache = new ElementCanvasCache();
