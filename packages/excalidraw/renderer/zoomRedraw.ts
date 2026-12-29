import {
  isAndroid,
  isIOS,
  MIME_TYPES,
  viewportCoordsToSceneCoords,
} from "@excalidraw/common";
import {
  elementWithCanvasCache,
  freeCanvas,
  generateElementWithCanvas,
  getBoundTextElement,
  getElementBounds,
  getElementCanvasStatus,
  isImageElement,
  isImageSpoilerHidden,
  isInitializedImageElement,
  STAND_IN_SIZE,
} from "@excalidraw/element";

import type {
  ExcalidrawElement,
  ExcalidrawImageElement,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import {
  getReductionLevel,
  getReductionSteps,
  ReducedImages,
} from "./reducedImages";

import type { NormalizedZoomValue } from "../types";

import type { ReducedImageRequest } from "./reducedImages";
import type {
  StaticCanvasRenderConfig,
  ZoomRedrawRenderConfig,
} from "../scene/types";

/** time for new bitmaps in one frame, in ms */
const FRAME_BUDGET = 12;
/** Each repaint draws the whole scene, so images that are ready wait for each
 * other this long, in ms. */
const IMAGE_REPAINT_INTERVAL = 150;
/** the same during a pan, which each draw disturbs */
const PAN_REPAINT_INTERVAL = 400;
/** a smaller image decodes in a few ms, so it is drawn directly */
const MIN_WORKER_PIXELS = 512 * 512;

type Point = Readonly<{ x: number; y: number }>;

type Scene = Parameters<ZoomRedrawRenderConfig["prepare"]>[0];

/**
 * MyOC: makes the canvas sharp after a zoom without a freeze.
 *
 * The bitmap of every visible element is from the old zoom level then. This
 * redraws them over several frames, nearest to the zoom center first, and the
 * scene shows the others stretched, as during the zoom. Large images are decoded
 * in workers.
 *
 * A large image that comes into view for the first time is decoded in a worker
 * too, also while the view only moves. It shows its placeholder or its thumbnail
 * until then, with no cross-fade: that would decode it on the main thread.
 */
export class ZoomRedraw implements ZoomRedrawRenderConfig {
  /** elements that the scene draws from their old bitmap, or as a placeholder
   * when they have none */
  private pending = new Set<ExcalidrawElement>();
  /** the window that owns the workers and the timer */
  private window: (Window & typeof globalThis) | null = null;
  private reducedImages: ReducedImages | null = null;
  private sink: HTMLCanvasElement | null = null;

  private zoom: number | null = null;
  /** viewport position of the last zoom */
  private zoomCenter: Point | null = null;
  /** the same for a gesture that has not been drawn yet */
  private nextZoomCenter: Point | null = null;
  /** no bitmap at this zoom level, e.g. too small */
  private undrawable = new WeakSet<ExcalidrawElement>();

  /** Images that were on the canvas before. The browser may still have them
   * decoded, and a placeholder in their place would flash. */
  private shownImages = new WeakSet<HTMLImageElement>();
  /** New elements that wait for a worker. They go on to wait when another
   * element shows the same image first. */
  private waitingIds = new Set<ExcalidrawElement["id"]>();
  private imageIds = new WeakMap<HTMLImageElement, number>();
  private nextImageId = 0;

  private lastRedraw = 0;
  private isPanning = false;
  /** the elements that were pending when the scene was drawn last */
  private drawnPending: ReadonlySet<ExcalidrawElement> = new Set();
  private repaintTimer: number | null = null;
  private repaintTime = 0;

  /** Small copies in normal memory, which stay when WebKit loses all pictures.
   * At most 64 KB each. */
  private previews = new WeakMap<HTMLImageElement, ImageData>();
  private hasPreviews = false;
  /** images that are transparent everywhere */
  private transparentImages = new WeakSet<HTMLImageElement>();
  /** images with a preview are not decoded before this time */
  private pauseEnd = -Infinity;

  constructor(
    private readonly options: {
      getWindow: () => Window & typeof globalThis;
      /** draws the scene in the next frame */
      requestRepaint: () => void;
      isOneByOne: () => boolean;
    },
  ) {}

  /** The viewport position that a gesture zoomed around. A zoom with none (a
   * button, an animation) starts at the middle of the view. */
  setZoomCenter(center: Point) {
    this.nextZoomCenter = center;
  }

  isTransparent(image: HTMLImageElement) {
    return this.transparentImages.has(image);
  }

  isPending(element: ExcalidrawElement) {
    return this.pending.has(element);
  }

  hasPending() {
    return this.pending.size > 0;
  }

  getReducedImage(
    element: ExcalidrawElement,
    renderConfig: StaticCanvasRenderConfig,
    zoom: number,
  ) {
    const request = this.getImageRequest(element, renderConfig, zoom);
    if (!request) {
      return undefined;
    }
    this.shownImages.add(request.image);
    this.waitingIds.delete(element.id);
    return this.reducedImages?.get(request.key);
  }

  /** Gives each large image with no bitmap to show a small one, from its preview.
   * It counts as one of another zoom level, so a worker still makes the sharp
   * one. */
  private drawPreviews({
    visibleElements,
    allElementsMap,
    renderConfig,
    appState,
  }: Scene) {
    if (!this.hasPreviews) {
      return;
    }
    for (const element of visibleElements) {
      const cached = elementWithCanvasCache.get(element);
      if (
        element.id === appState.croppingElementId ||
        (cached
          ? // a small one that looks different now, e.g. after a change of theme
            elementWithCanvasCache.isSharp(cached) ||
            getElementCanvasStatus(
              element,
              allElementsMap,
              renderConfig,
              appState,
            ) !== "outdated"
          : !this.isNewImage(element, renderConfig, appState.zoom.value))
      ) {
        continue;
      }
      const request = this.getImageRequest(
        element,
        renderConfig,
        appState.zoom.value,
      );
      const preview = request && this.previews.get(request.image);
      if (!preview) {
        continue;
      }
      const canvas = this.options.getWindow().document.createElement("canvas");
      try {
        canvas.width = preview.width;
        canvas.height = preview.height;
        // in normal memory too
        canvas
          .getContext("2d", { willReadFrequently: true })!
          .putImageData(preview, 0, 0);
        const zoom = Math.min(
          appState.zoom.value,
          STAND_IN_SIZE /
            Math.max(element.width, element.height) /
            renderConfig.scale,
        );
        const drawn = generateElementWithCanvas(
          element,
          allElementsMap,
          {
            ...renderConfig,
            zoomRedraw: {
              prepare: () => {},
              isNewImage: () => false,
              isPending: () => false,
              hasPending: () => false,
              getReducedImage: () => canvas,
            },
          },
          { ...appState, zoom: { value: zoom as NormalizedZoomValue } },
        );
        if (drawn) {
          elementWithCanvasCache.makeOutOfDate(drawn);
        }
      } catch {
        // no memory is left for a canvas: it stays a placeholder
      } finally {
        freeCanvas(canvas);
      }
    }
  }

  /** Redraws what fits in one frame. Call it before each draw of the scene,
   * and with `isDrawn` off when its last drawing is only moved. */
  prepare(
    scene: Scene,
    {
      isDrawn,
      isPanning,
      isMissing,
    }: Parameters<ZoomRedrawRenderConfig["prepare"]>[1],
  ) {
    const { renderConfig, allElementsMap, appState } = scene;
    const zoom = appState.zoom.value;
    this.isPanning = isPanning;
    this.pending.clear();
    this.drawPreviews(scene);

    if (appState.shouldCacheIgnoreZoom) {
      this.cancel();
      if (isDrawn) {
        this.reducedImages?.ignoreFrames();
      } else {
        this.reducedImages?.watchZoom();
      }
      // a new image waits for the end of the zoom
      for (const element of scene.visibleElements) {
        if (this.isNewImage(element, renderConfig, zoom)) {
          this.pending.add(element);
        }
      }
      return;
    }
    this.reducedImages?.ignoreFrames();

    const isNewZoom = this.zoom !== zoom;
    if (isNewZoom || this.nextZoomCenter) {
      this.zoom = zoom;
      this.zoomCenter = this.nextZoomCenter;
      this.nextZoomCenter = null;
    }
    if (isNewZoom) {
      this.undrawable = new WeakSet();
    }

    const elements = this.getWaitingElements(scene);
    const reducedImages = this.getReducedImages();
    if (!elements.length && isDrawn) {
      this.cancel();
      this.lastRedraw = performance.now();
      this.drawnPending = new Set();
      return;
    }

    const requests = new Map<ExcalidrawElement, ReducedImageRequest>();
    for (const element of elements) {
      this.pending.add(element);
      const request = this.getImageRequest(element, renderConfig, zoom);
      if (request) {
        requests.set(element, request);
      }
    }

    const pause = this.pauseEnd - performance.now();
    const jobs = Array.from(requests.values());
    reducedImages.request(
      pause > 0 ? jobs.filter(({ image }) => !this.previews.has(image)) : jobs,
    );
    const isInWorker = (element: ExcalidrawElement) => {
      const request = requests.get(element);
      return (
        !!request &&
        !reducedImages.has(request.key) &&
        !reducedImages.hasFailed(request.image)
      );
    };

    if (!isDrawn) {
      // Images that come into view are decoded. A draw is only worth it for an
      // element that shows as a placeholder or not at all, or that the last
      // drawing has stretched: the overview shows the others.
      if (
        scene.visibleElements.some(
          (element) =>
            (isMissing(element) || this.drawnPending.has(element)) &&
            !isInWorker(element),
        )
      ) {
        this.scheduleRepaint();
      }
      return;
    }

    const start = performance.now();
    let isFirst = true;
    let isOverBudget = false;
    for (const element of elements) {
      if (isInWorker(element)) {
        continue;
      }
      if (!isFirst && performance.now() - start > FRAME_BUDGET) {
        isOverBudget = true;
        break;
      }
      isFirst = false;
      this.pending.delete(element);
      try {
        const redrawn = generateElementWithCanvas(
          element,
          allElementsMap,
          renderConfig,
          appState,
        );
        if (redrawn) {
          this.flush(redrawn.canvas);
        } else {
          this.undrawable.add(element);
        }
      } catch {
        // the scene fails on it too, and logs it
        this.undrawable.add(element);
      }
    }

    this.lastRedraw = performance.now();
    this.drawnPending = new Set(this.pending);
    // This pass drew every image that was ready. Before `setNeeded`: that can
    // start a job, and a job that fails at once needs a new timer.
    this.clearRepaintTimer();
    reducedImages.setNeeded(
      new Set(
        Array.from(requests)
          .filter(([element]) => this.pending.has(element))
          .map(([, request]) => request.key),
      ),
    );
    if (isOverBudget && isPanning) {
      this.scheduleRepaint();
    } else if (isOverBudget) {
      this.options.requestRepaint();
    } else if (pause > 0 && this.pending.size) {
      this.scheduleRepaint(pause);
    }
  }

  /** The instance can be used again after this: React's strict mode mounts an
   * editor twice. */
  destroy() {
    this.pending.clear();
    this.waitingIds.clear();
    this.drawnPending = new Set();
    this.clearRepaintTimer();
    this.reducedImages?.reset();
    this.sink = null;
    this.zoom = null;
  }

  /** Call it when all pictures are lost. Each large image then waits for a
   * worker, as if it was never drawn: many of them at once would freeze the
   * page. Those with a preview show it, and wait at least `delay` ms. */
  forget(delay: number) {
    this.destroy();
    this.shownImages = new WeakSet();
    this.transparentImages = new WeakSet();
    this.pauseEnd = performance.now() + delay;
  }

  private cancel() {
    this.clearRepaintTimer();
    this.reducedImages?.request([]);
  }

  private getReducedImages() {
    const window = this.options.getWindow();
    if (!this.reducedImages || this.window !== window) {
      // the workers and the timer of a window that closed never answer
      this.clearRepaintTimer();
      this.reducedImages?.destroy();
      this.window = window;
      this.reducedImages = new ReducedImages({
        window,
        isOneByOne: this.options.isOneByOne,
        onSettled: this.onImageSettled,
        // only WebKit loses pictures without an event
        getPreviewSize: (image) =>
          isIOS && !this.previews.has(image) ? STAND_IN_SIZE : undefined,
        onPreview: (image, preview) => {
          if (preview.data.some((value, index) => index % 4 === 3 && value)) {
            this.previews.set(image, preview);
            this.hasPreviews = true;
          } else {
            // or the browser has emptied it, and `forget` comes soon
            this.transparentImages.add(image);
          }
        },
      });
    }
    return this.reducedImages;
  }

  private clearRepaintTimer() {
    if (this.repaintTimer !== null) {
      this.window?.clearTimeout(this.repaintTimer);
      this.repaintTimer = null;
    }
  }

  private onImageSettled = () => {
    // each step of a pan looks for itself
    if (this.pending.size && !this.isPanning) {
      this.scheduleRepaint();
    }
  };

  private scheduleRepaint(delay = 0) {
    const interval = this.isPanning
      ? PAN_REPAINT_INTERVAL
      : IMAGE_REPAINT_INTERVAL;
    const now = performance.now();
    const time = Math.max(now + delay, this.lastRedraw + interval);
    if (this.repaintTimer !== null) {
      if (this.repaintTime <= time) {
        return;
      }
      this.clearRepaintTimer();
    }
    this.repaintTime = time;
    this.repaintTimer = this.window!.setTimeout(() => {
      this.repaintTimer = null;
      this.options.requestRepaint();
    }, Math.max(0, time - now));
  }

  /** whether it is a large image that was never drawn */
  isNewImage(
    element: ExcalidrawElement,
    renderConfig: StaticCanvasRenderConfig,
    zoom: number,
  ) {
    if (elementWithCanvasCache.has(element) || !isImageElement(element)) {
      return false;
    }
    const request = this.getImageRequest(element, renderConfig, zoom);
    return (
      !!request &&
      (!this.shownImages.has(request.image) || this.waitingIds.has(element.id))
    );
  }

  /** Visible elements whose bitmap is only out of date by the zoom level, and
   * new images. Nearest to the zoom center first. */
  private getWaitingElements({
    visibleElements,
    elementsMap,
    allElementsMap,
    renderConfig,
    appState,
  }: Scene) {
    const elements = new Set<NonDeletedExcalidrawElement>();
    const add = (element: NonDeletedExcalidrawElement | null) => {
      if (
        !element ||
        this.undrawable.has(element) ||
        // the crop editor draws the whole image next to this bitmap, so they
        // must match
        element.id === appState.croppingElementId
      ) {
        return;
      }
      const cached = elementWithCanvasCache.get(element);
      if (
        cached
          ? cached.zoomValue !== appState.zoom.value &&
            getElementCanvasStatus(
              element,
              allElementsMap,
              renderConfig,
              appState,
            ) === "oldZoom"
          : this.isNewImage(element, renderConfig, appState.zoom.value)
      ) {
        if (!cached) {
          this.waitingIds.add(element.id);
        }
        elements.add(element);
      }
    };
    for (const element of visibleElements) {
      add(element);
      add(getBoundTextElement(element, elementsMap));
    }
    if (!elements.size) {
      return [];
    }

    const center = viewportCoordsToSceneCoords(
      {
        clientX: this.zoomCenter?.x ?? appState.offsetLeft + appState.width / 2,
        clientY: this.zoomCenter?.y ?? appState.offsetTop + appState.height / 2,
      },
      appState,
    );
    return Array.from(elements, (element, index) => {
      const [x1, y1, x2, y2] = getElementBounds(element, allElementsMap);
      return {
        element,
        index,
        distance: Math.hypot(
          Math.max(x1 - center.x, 0, center.x - x2),
          Math.max(y1 - center.y, 0, center.y - y2),
        ),
      };
    })
      .sort(
        // of elements that lie on each other, the top one first
        (a, b) => a.distance - b.distance || b.index - a.index,
      )
      .map(({ element }) => element);
  }

  /** the reduced copy that the element needs, or null when it is not an image
   * that a worker can decode */
  private getImageRequest(
    element: ExcalidrawElement,
    renderConfig: StaticCanvasRenderConfig,
    zoom: number,
  ): ReducedImageRequest | null {
    if (
      !isInitializedImageElement(element) ||
      isImageSpoilerHidden(element, renderConfig.spoiler)
    ) {
      return null;
    }
    const cacheEntry = renderConfig.imageCache.get(element.fileId);
    if (
      !cacheEntry ||
      cacheEntry.image instanceof Promise ||
      cacheEntry.mimeType === MIME_TYPES.svg ||
      cacheEntry.mimeType === MIME_TYPES.gif ||
      !cacheEntry.blob
    ) {
      return null;
    }

    const { image, blob } = cacheEntry;
    const natural = { width: image.naturalWidth, height: image.naturalHeight };
    if (natural.width * natural.height < MIN_WORKER_PIXELS) {
      return null;
    }
    const level = getReductionLevel(
      natural,
      getImageTargetSize(element, renderConfig.scale * zoom),
    );
    return {
      key: `${this.getImageId(image)}:${level}`,
      image,
      blob,
      steps: getReductionSteps(natural, level),
    };
  }

  /** Call it for an image that is not drawn any more: nothing can use its reduced
   * copies again. */
  forgetImage(image: HTMLImageElement) {
    const id = this.imageIds.get(image);
    if (id !== undefined) {
      this.reducedImages?.forget(`${id}:`);
    }
    // a worker decodes it when it comes back
    this.shownImages.delete(image);
  }

  private getImageId(image: HTMLImageElement) {
    let id = this.imageIds.get(image);
    if (id === undefined) {
      id = this.nextImageId++;
      this.imageIds.set(image, id);
    }
    return id;
  }

  /**
   * The raster of a canvas can wait until something reads it. Drawing it to
   * another canvas starts it now, so that the frame budget counts it. Not on
   * Android: there it made the longest frame of a phone three times as long.
   */
  private flush(canvas: HTMLCanvasElement) {
    if (isAndroid) {
      return;
    }
    this.sink ??= canvas.ownerDocument.createElement("canvas");
    // also drops what was drawn before
    this.sink.width = 1;
    this.sink.height = 1;
    this.sink.getContext("2d")?.drawImage(canvas, 0, 0, 1, 1);
  }
}

/** the size of the whole image on screen, in device pixels */
export const getImageTargetSize = (
  { width, height, crop }: ExcalidrawImageElement,
  scale: number,
) => ({
  width: width * scale * (crop ? crop.naturalWidth / crop.width : 1),
  height: height * scale * (crop ? crop.naturalHeight / crop.height : 1),
});
