import { isAndroid, isIOS } from "@excalidraw/common";

import { isImageElement } from "./typeChecks";

import type { ExcalidrawElementWithCanvas } from "./renderElement";
import type { RenderEnvironment } from "./renderEnvironment";
import type { ExcalidrawElement, ExcalidrawImageElement } from "./types";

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

const BYTES_PER_PIXEL = 4;

/** The limit is never lower than this, also after losses. */
const MIN_LIMIT = 32 * 1024 * 1024;

/**
 * The most pixels that each image can get, so that all together stay within a
 * total. Those that need less leave the rest to the others.
 */
export const getPixelCap = (needs: readonly number[], total: number) => {
  let rest = total;
  const sorted = [...needs].sort((a, b) => a - b);
  for (const [index, need] of sorted.entries()) {
    const share = rest / (sorted.length - index);
    if (need > share) {
      return share;
    }
    rest -= need;
  }
  return Infinity;
};

/** longest side of what stays of a dropped canvas, in px (at most 64 KB) */
export const STAND_IN_SIZE = 128;

/**
 * Time between the draw of a stand-in and the free of its source, in ms. Safari
 * stops for half a second when the source of a new draw is freed at once.
 */
export const FREE_DELAY = 100;

/** of a canvas that is never sharp */
const NO_ZOOM = 0 as ExcalidrawElementWithCanvas["zoomValue"];

const getByteLength = ({ width, height }: HTMLCanvasElement) =>
  width * height * BYTES_PER_PIXEL;

/** Two objects with the same id can be in one draw: an embed and its label. */
const getKey = ({ type, id }: ExcalidrawElement) => `${type}:${id}`;

/** Frees the memory now. Else it waits for the garbage collector. */
export const freeCanvas = (canvas: HTMLCanvasElement) => {
  canvas.width = 0;
  canvas.height = 0;
};

/** Throws when no memory is left. */
const createStandIn = ({
  canvas,
  scale,
  environment,
}: ExcalidrawElementWithCanvas): Pick<
  ExcalidrawElementWithCanvas,
  "canvas" | "scale" | "zoomValue"
> => {
  const { width, height } = canvas;
  const ratio = STAND_IN_SIZE / Math.max(width, height);
  const standIn = environment.createCanvas();
  standIn.width = Math.ceil(width * ratio);
  standIn.height = Math.ceil(height * ratio);
  const context = standIn.getContext("2d")!;
  context.imageSmoothingQuality = "medium";
  context.drawImage(canvas, 0, 0, width * ratio, height * ratio);
  return {
    canvas: standIn,
    scale: scale * ratio,
    zoomValue: NO_ZOOM,
  };
};

type CacheRecord = {
  entry: ExcalidrawElementWithCanvas;
  /** number of the last draw that had the element on screen */
  lastDraw: number;
  /** the element looks different now */
  isOutdated: boolean;
  /** most pixels that it could get when it was made */
  pixelCap: number;
  /** false for a canvas that is too small to shrink */
  isLarge: boolean;
};

/**
 * MyOC: the canvas of each element, with a limit on their total size. Above it,
 * the canvases that the last draw did not use shrink to a small stand-in, the
 * least recently drawn first. A stand-in counts as a canvas of another zoom
 * level, so it is drawn stretched until the element has a sharp canvas again, as
 * after a zoom.
 */
class ElementCanvasCache {
  private records = new WeakMap<ExcalidrawElement, CacheRecord>();
  /** The canvases that can shrink, by editor, and type and id of the element. Not weak: the
   * garbage collector takes a record long before the memory of its canvas, and
   * nothing could free or count that one then. So an element has one canvas, also
   * when a host replaces its object, and those of elements that are gone count
   * for the limit until they go. */
  private large = new Map<RenderEnvironment, Map<string, CacheRecord>>();
  /** size of the large canvases */
  private bytes = 0;
  /** lower after the browser has emptied the canvases */
  private limit = ELEMENT_CANVASES_MAX_BYTES;
  private trimAbove = this.limit;
  /** most pixels of the canvas of one image, for what is on screen now */
  private imagePixelCap = Infinity;
  /** the large canvases that a stand-in has replaced, the oldest first */
  private waiting = new Set<HTMLCanvasElement>();
  private waitingBytes = 0;
  /** number of the current draw of a scene */
  private draw = 0;

  get(element: ExcalidrawElement) {
    const record = this.records.get(element);
    return record?.isOutdated ? undefined : record?.entry;
  }

  has(element: ExcalidrawElement) {
    return !!this.get(element);
  }

  set(element: ExcalidrawElement, entry: ExcalidrawElementWithCanvas) {
    const previous = this.records.get(element);
    if (previous) {
      this.drop(previous);
    }
    const record: CacheRecord = {
      entry,
      lastDraw: this.draw,
      isOutdated: false,
      pixelCap: this.imagePixelCap,
      isLarge: false,
    };
    this.records.set(element, record);
    if (Math.max(entry.canvas.width, entry.canvas.height) > STAND_IN_SIZE) {
      const key = getKey(element);
      // that of an older object of the same element
      const replaced = this.large.get(entry.environment)?.get(key);
      if (replaced) {
        this.drop(replaced);
      }
      record.isLarge = true;
      // after the drop, which can remove the map
      let ofEditor = this.large.get(entry.environment);
      if (!ofEditor) {
        ofEditor = new Map();
        this.large.set(entry.environment, ofEditor);
      }
      ofEditor.set(key, record);
      this.bytes += getByteLength(entry.canvas);
      if (this.bytes > this.trimAbove) {
        this.trim();
      }
    }
  }

  /** Call it when the element looks different. A draw can still use the canvas,
   * so it is freed when a new one replaces it, or above the limit. */
  invalidate(element: ExcalidrawElement) {
    const record = this.records.get(element);
    if (record) {
      record.isOutdated = true;
    }
  }

  /** Call it for an element that needs no canvas any more. Keeps the canvas when
   * the last draw showed it. */
  delete(element: ExcalidrawElement) {
    const record = this.records.get(element);
    if (record && record.lastDraw !== this.draw) {
      this.records.delete(element);
      this.forget(record);
      this.freeLater(record.entry.canvas);
    }
  }

  /** Call it for a canvas that the browser has emptied. */
  remove(element: ExcalidrawElement) {
    const record = this.records.get(element);
    if (record) {
      this.drop(record);
    }
  }

  /** Call it when an editor closes or gets another environment. Its canvases, and
   * its document with them, would else stay until the limit pushes them out. */
  release(environment: RenderEnvironment) {
    this.large.get(environment)?.forEach((record) => this.drop(record));
    this.freeWaiting();
  }

  /** most pixels for the canvas of one image */
  getMaxImagePixels() {
    return IMAGE_CANVAS_MAX_PIXELS
      ? Math.min(IMAGE_CANVAS_MAX_PIXELS, this.imagePixelCap)
      : undefined;
  }

  /** Call it when the browser has emptied the canvases. */
  clear() {
    for (const ofEditor of this.large.values()) {
      ofEditor.forEach((record) => this.drop(record));
    }
    // the small ones too
    this.records = new WeakMap();
    this.freeWaiting();
  }

  /** Call it when the browser had too little memory. No browser tells how much is
   * free. The lower limit stays until the page closes. */
  lowerLimit() {
    this.limit = this.trimAbove = Math.max(MIN_LIMIT, this.limit / 2);
  }

  /** The canvas counts as one of another zoom level from now on: it shows until
   * there is a new one. */
  makeOutOfDate(entry: ExcalidrawElementWithCanvas) {
    entry.zoomValue = NO_ZOOM;
  }

  /** false for a small one, and for one that is out of date */
  isSharp({ zoomValue }: ExcalidrawElementWithCanvas) {
    return zoomValue !== NO_ZOOM;
  }

  /** Call it when the page goes to the background: shrinks all that the last
   * draw did not show. */
  freeUnseen() {
    this.trim(0);
    this.freeWaiting();
  }

  private drop(record: CacheRecord) {
    this.records.delete(record.entry.element);
    this.forget(record);
    freeCanvas(record.entry.canvas);
  }

  /** stops counting a large canvas */
  private forget(record: CacheRecord) {
    if (record.isLarge) {
      const { element, environment, canvas } = record.entry;
      const ofEditor = this.large.get(environment);
      ofEditor?.delete(getKey(element));
      if (!ofEditor?.size) {
        // it holds the document of the editor
        this.large.delete(environment);
      }
      this.bytes -= getByteLength(canvas);
      record.isLarge = false;
    }
  }

  /** What waits comes on top of the limit, and is never more than half. Above it,
   * the oldest are freed at once: a pause of Safari is better than a crash. */
  private freeLater(canvas: HTMLCanvasElement) {
    this.waiting.add(canvas);
    this.waitingBytes += getByteLength(canvas);
    setTimeout(() => this.free(canvas), FREE_DELAY);
    for (const oldest of this.waiting) {
      if (this.waitingBytes <= this.limit / 2) {
        break;
      }
      this.free(oldest);
    }
  }

  private free(canvas: HTMLCanvasElement) {
    if (this.waiting.delete(canvas)) {
      this.waitingBytes -= getByteLength(canvas);
      freeCanvas(canvas);
    }
  }

  /** Call it when no memory is left for a canvas. */
  freeWaiting() {
    this.waiting.forEach((canvas) => this.free(canvas));
  }

  /** Call it before each draw of a scene. The canvases of these elements stay
   * until the next draw of a scene, which can be that of another editor. */
  startDraw(
    visibleElements: readonly ExcalidrawElement[],
    /** px of a canvas for each unit of the scene */
    scale: number,
  ) {
    this.draw++;
    if (IMAGE_CANVAS_MAX_PIXELS) {
      this.shareLimit(visibleElements.filter(isImageElement), scale);
    }
    for (const element of visibleElements) {
      const record = this.records.get(element);
      if (record) {
        record.lastDraw = this.draw;
      }
    }
    if (this.bytes > this.limit) {
      this.trim();
    }
  }

  /** Divides the limit between the images on screen, and makes canvases out of
   * date that got a very different share before. */
  private shareLimit(images: readonly ExcalidrawImageElement[], scale: number) {
    const needs = images.map(({ width, height }) =>
      Math.min(width * height * scale * scale, IMAGE_CANVAS_MAX_PIXELS!),
    );
    const cap = getPixelCap(needs, this.limit / BYTES_PER_PIXEL);
    this.imagePixelCap = cap;
    images.forEach((image, index) => {
      const record = this.records.get(image);
      if (!record) {
        return;
      }
      const need = needs[index];
      const isTooSmall = record.pixelCap < Math.min(need, cap) / 2;
      const isTooLarge =
        Math.min(record.pixelCap, need) > cap * 2 && this.bytes > this.limit;
      if (isTooSmall || isTooLarge) {
        this.makeOutOfDate(record.entry);
      }
    });
  }

  /** Looks at all canvases, so it makes room for some more bytes. */
  private trim(limit = this.limit * (15 / 16)) {
    const offScreen: CacheRecord[] = [];
    for (const ofEditor of this.large.values()) {
      for (const record of ofEditor.values()) {
        if (record.lastDraw !== this.draw) {
          offScreen.push(record);
        }
      }
    }
    offScreen.sort(
      (a, b) =>
        Number(b.isOutdated) - Number(a.isOutdated) || a.lastDraw - b.lastDraw,
    );
    for (const record of offScreen) {
      if (this.bytes <= limit) {
        break;
      }
      if (record.isOutdated) {
        this.drop(record);
        continue;
      }
      try {
        const { canvas } = record.entry;
        const standIn = createStandIn(record.entry);
        this.forget(record);
        this.freeLater(canvas);
        Object.assign(record.entry, standIn);
      } catch {
        // no memory is left for a canvas
        this.drop(record);
        this.freeWaiting();
      }
    }
    // what is on screen can be above the limit
    this.trimAbove = Math.max(this.limit, this.bytes + this.limit / 16);
  }
}

export const elementWithCanvasCache = new ElementCanvasCache();
