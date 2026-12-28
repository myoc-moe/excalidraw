import {
  isChrome,
  isIPhone,
  isWebKit,
  MIME_TYPES,
  viewportCoordsToSceneCoords,
} from "@excalidraw/common";
import {
  elementWithCanvasCache,
  generateElementWithCanvas,
  getBoundTextElement,
  getElementBounds,
  getElementCanvasStatus,
  isImageElement,
  isImageSpoilerHidden,
  isInitializedImageElement,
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

/** Set it to false to keep only the iPhone on the old way. It has the least
 * memory, and too much of it makes the page reload. */
const IS_ON_FOR_IPHONE = true;

/**
 * Chromium (also Electron and the Android WebView) and WebKit (Safari, and the
 * browsers and apps on iPad and iPhone). Firefox decodes slower in workers than
 * on the main thread.
 */
export const isZoomRedrawSupported = () =>
  isChrome || (isWebKit && (IS_ON_FOR_IPHONE || !isIPhone));

/**
 * Whether new images may be drawn without a worker while they fit in the frame
 * budget. An iPad decodes a photo in a few ms, and starting the workers takes
 * longer. Not on an iPhone: the page would hold the photos at full size.
 */
const canTryDirectDraw = () => isWebKit && !isIPhone;

type Point = Readonly<{ x: number; y: number }>;

type Scene = Parameters<ZoomRedrawRenderConfig["prepare"]>[0];

/**
 * MyOC: makes the canvas sharp after a zoom without a freeze.
 *
 * The bitmap of every visible element is from the old zoom level then. This
 * redraws them over several frames, nearest to the zoom center first, and the
 * scene shows the others stretched, as during the zoom. The nearest image is
 * decoded on the main thread at once, the other images in workers.
 *
 * A large image that comes into view for the first time is decoded in a worker
 * too, also while the view only moves. It shows its placeholder until then. See
 * `canTryDirectDraw` for the exception.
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
  /** the image to decode on the main thread, chosen once for each zoom level */
  private leadImageId: ExcalidrawElement["id"] | null = null;
  /** no bitmap at this zoom level, e.g. too small */
  private undrawable = new WeakSet<ExcalidrawElement>();

  /** Images that were on the canvas before. The browser may still have them
   * decoded, and a placeholder in their place would flash. */
  private shownImages = new WeakSet<HTMLImageElement>();
  private imageIds = new WeakMap<HTMLImageElement, number>();
  private nextImageId = 0;

  private lastRedraw = 0;
  private isPanning = false;
  /** the elements that were pending when the scene was drawn last */
  private drawnPending: ReadonlySet<ExcalidrawElement> = new Set();
  private repaintTimer: number | null = null;
  /** Set for good when a new image that was drawn without a worker took longer
   * than a frame has: another try would be another freeze. */
  private isDirectDrawTooSlow = false;

  constructor(
    private readonly options: {
      getWindow: () => Window & typeof globalThis;
      /** draws the scene in the next frame */
      requestRepaint: () => void;
    },
  ) {}

  /** The viewport position that a gesture zoomed around. A zoom with none (a
   * button, an animation) starts at the middle of the view. */
  setZoomCenter(center: Point) {
    this.nextZoomCenter = center;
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
    return this.reducedImages?.get(request.key);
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

    if (appState.shouldCacheIgnoreZoom) {
      this.cancel();
      // a new image waits for the end of the zoom
      for (const element of scene.visibleElements) {
        if (this.isNewImage(element, renderConfig, zoom)) {
          this.pending.add(element);
        }
      }
      return;
    }

    const isNewZoom = this.zoom !== zoom;
    if (isNewZoom || this.nextZoomCenter) {
      this.zoom = zoom;
      this.zoomCenter = this.nextZoomCenter;
      this.nextZoomCenter = null;
    }
    if (isNewZoom) {
      this.leadImageId = null;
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

    if (isNewZoom) {
      const nearestImage = elements.find(
        (element) =>
          requests.has(element) && elementWithCanvasCache.has(element),
      );
      if (nearestImage && !reducedImages.has(requests.get(nearestImage)!.key)) {
        this.leadImageId = nearestImage.id;
      }
    }
    const requestCopies = () =>
      reducedImages.request(
        Array.from(requests)
          .filter(
            ([element]) =>
              this.pending.has(element) && element.id !== this.leadImageId,
          )
          .map(([, request]) => request),
      );
    const isDirectDrawAllowed =
      isDrawn && !isPanning && canTryDirectDraw() && !this.isDirectDrawTooSlow;
    if (!isDirectDrawAllowed) {
      requestCopies();
    }
    const isInWorker = (element: ExcalidrawElement) => {
      const request = requests.get(element);
      return (
        !!request &&
        element.id !== this.leadImageId &&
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
      const isDirect =
        isDirectDrawAllowed &&
        !this.isDirectDrawTooSlow &&
        isInWorker(element) &&
        !elementWithCanvasCache.has(element) &&
        !reducedImages.isRunning(requests.get(element)!.key);
      if (isInWorker(element) && !isDirect) {
        continue;
      }
      if (isDirect) {
        // the time of what was drawn before is not the time of this image
        this.waitForDrawing();
      }
      if (!isFirst && performance.now() - start > FRAME_BUDGET) {
        isOverBudget = true;
        break;
      }
      isFirst = false;
      this.pending.delete(element);
      const drawStart = performance.now();
      try {
        const redrawn = generateElementWithCanvas(
          element,
          allElementsMap,
          renderConfig,
          appState,
        );
        if (redrawn) {
          this.flush(redrawn.canvas);
          if (isWebKit && requests.has(element)) {
            this.waitForDrawing();
          }
        } else {
          this.undrawable.add(element);
        }
      } catch {
        // the scene fails on it too, and logs it
        this.undrawable.add(element);
      }
      if (isDirect && performance.now() - drawStart > FRAME_BUDGET) {
        this.isDirectDrawTooSlow = true;
      }
    }

    this.lastRedraw = performance.now();
    this.drawnPending = new Set(this.pending);
    // This pass drew every image that was ready. Before `setNeeded`: that can
    // start a job, and a job that fails at once needs a new timer.
    this.clearRepaintTimer();
    if (isDirectDrawAllowed) {
      // only now, so that the nearest images do not wait for a worker
      requestCopies();
    }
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
    }
  }

  /** The instance can be used again after this: React's strict mode mounts an
   * editor twice. */
  destroy() {
    this.pending.clear();
    this.drawnPending = new Set();
    this.clearRepaintTimer();
    this.reducedImages?.destroy();
    this.reducedImages = null;
    this.sink = null;
    this.isDirectDrawTooSlow = false;
    this.zoom = null;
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
        onSettled: this.onImageSettled,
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

  private scheduleRepaint() {
    if (this.repaintTimer !== null) {
      return;
    }
    const interval = this.isPanning
      ? PAN_REPAINT_INTERVAL
      : IMAGE_REPAINT_INTERVAL;
    this.repaintTimer = this.window!.setTimeout(() => {
      this.repaintTimer = null;
      this.options.requestRepaint();
    }, Math.max(0, this.lastRedraw + interval - performance.now()));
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
    if (!request || this.shownImages.has(request.image)) {
      return false;
    }
    const { transitionStart } = renderConfig.imageCache.get(element.fileId!)!;
    return (
      transitionStart === undefined ||
      // the cross-fade from a thumbnail draws the image in each frame
      performance.now() - transitionStart >=
        (renderConfig.imageTransitionDuration ?? 0)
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
   * another canvas starts it now, so that the frame budget counts it.
   */
  private flush(canvas: HTMLCanvasElement) {
    this.sink ??= canvas.ownerDocument.createElement("canvas");
    // also drops what was drawn before
    this.sink.width = 1;
    this.sink.height = 1;
    this.sink.getContext("2d")?.drawImage(canvas, 0, 0, 1, 1);
  }

  /** WebKit can draw in another process, and only reading a pixel waits for
   * that. Only for images: small shapes would take longer to read than to draw. */
  private waitForDrawing() {
    this.sink ??= this.window!.document.createElement("canvas");
    const context = this.sink.getContext("2d");
    // a canvas with nothing new to draw could answer without waiting
    context?.fillRect(0, 0, 1, 1);
    try {
      context?.getImageData(0, 0, 1, 1);
    } catch {
      // An element, e.g. an SVG with foreign content, can make a canvas
      // unreadable for good. Only this one time is lost.
      this.sink = null;
    }
  }
}

/** the size of the whole image on screen, in device pixels */
const getImageTargetSize = (
  { width, height, crop }: ExcalidrawImageElement,
  scale: number,
) => ({
  width: width * scale * (crop ? crop.naturalWidth / crop.width : 1),
  height: height * scale * (crop ? crop.naturalHeight / crop.height : 1),
});
