import {
  createViewportBoxTest,
  isAndroid,
  isIOS,
  MIME_TYPES,
} from "@excalidraw/common";
import {
  elementWithCanvasCache,
  getBinaryFileBlob,
  getElementBounds,
  getInitializedImageElements,
  getLoadedThumbnail,
  ShapeCache,
  updateImageCache,
} from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import { getImageTargetSize } from "../renderer/zoomRedraw";

import type App from "./App";
import type { AppClassProperties, BinaryFileData } from "../types";

type ImageCacheEntry = NonNullable<
  ReturnType<AppClassProperties["imageCache"]["get"]>
>;

/** ms between two looks at the view */
const CHECK_INTERVAL = 100;
/** px on screen for each ms. In a faster pan, originals that load would make it
 * stutter, and the photos are gone before they are sharp. */
const MAX_SPEED = 0.5;
/** More at one time keep the main thread busy: it receives their bytes. */
const MAX_LOADS = 6;
/** ms after which a load no longer counts for that: the host can have to download
 * the file again */
const SLOW_LOAD = 3000;
/** Above this size of their files, originals that are far from the view give way
 * to their thumbnails. Not lower on computers: Chromium takes about 4 ms to clean
 * up each of them, all in one frame. */
export const MAX_ORIGINAL_BYTES =
  (isIOS || isAndroid ? 150 : 300) * 1000 * 1000;
/** They go until the size is this part of the limit. Else each new photo at the
 * limit would push out another one. */
const TRIM_TO = 0.75;
/** ms until an original that did not load is tried again, if it is still needed.
 * Its file can be back then, e.g. after a time offline. */
const RETRY_AFTER = 10_000;

/**
 * MyOC: loads the original of a photo only when its thumbnail has too few pixels
 * for the view.
 *
 * The browser keeps the bytes of each `<img>` in memory, for as long as it
 * exists. So a photo whose file is there keeps the `<img>` of its thumbnail,
 * until it is on or near the screen and drawn larger than that. When all
 * originals take too much, those that were not near the screen for the longest
 * time go back to their thumbnail. Exports and copies read the files, so they
 * always have the originals.
 */
export class AppLateImages {
  private loading = new Map<FileId, { start: number; done: Promise<void> }>();
  /** The originals that took the place of a thumbnail. The one that was near the
   * screen last is at the end. */
  private originals = new Map<
    FileId,
    { bytes: number; thumbnailEntry: ImageCacheEntry; image: HTMLImageElement }
  >();
  /** files that were near the screen at the last look, or are in use */
  private kept = new Set<FileId>();
  /** when they failed. They keep their thumbnail. */
  private failed = new Map<FileId, number>();
  private timer: number | null = null;
  /** whether more originals wait for a load to end */
  private isFull = false;
  /** the window of the timer and the loads */
  private ownerWindow: Window | null = null;
  /** the last view, and how fast it moved to there */
  private view: Readonly<{
    zoom: number;
    scrollX: number;
    scrollY: number;
    rotation: number;
    time: number;
    speed: number;
  }> | null = null;

  constructor(private app: App) {}

  /** Whether a file can keep its thumbnail for now. Only a JPEG: the others can
   * be transparent, and their thumbnail can have a background. */
  canWait = ({ id, mimeType }: Pick<BinaryFileData, "id" | "mimeType">) =>
    mimeType === MIME_TYPES.jpg &&
    !!getLoadedThumbnail(this.app.imageCache.get(id));

  /** Call it when the view or an element may have changed. */
  schedule = () => {
    const { ownerWindow } = this.app;
    if (this.ownerWindow !== ownerWindow) {
      // the last one can be closed, and then nothing in it ends
      this.stop();
      this.ownerWindow = ownerWindow;
    }
    this.updateView();
    if (this.timer !== null) {
      return;
    }
    this.timer = ownerWindow.setTimeout(() => {
      this.timer = null;
      if (this.isMoving()) {
        this.schedule();
      } else {
        this.loadNeeded();
      }
    }, CHECK_INTERVAL);
  };

  /** A pan by hand and a zoom end later than their last step: on a slow device,
   * two steps are further apart than two looks. */
  private isMoving() {
    return (
      !this.isSlow() &&
      (this.app.state.shouldCacheIgnoreZoom ||
        this.app.canvasLayers.isPanning() ||
        // e.g. a pinch in Safari on a Mac, which sets neither. A timer can be a
        // bit early.
        (!!this.view &&
          performance.now() - this.view.time < CHECK_INTERVAL - 5))
    );
  }

  private isSlow() {
    return (
      !this.app.state.shouldCacheIgnoreZoom &&
      !!this.view &&
      this.view.speed < MAX_SPEED
    );
  }

  private updateView() {
    const { scrollX, scrollY, zoom, viewpointRotation } = this.app.state;
    const last = this.view;
    if (
      last?.zoom === zoom.value &&
      last.scrollX === scrollX &&
      last.scrollY === scrollY &&
      last.rotation === viewpointRotation
    ) {
      return;
    }
    const time = performance.now();
    this.view = {
      zoom: zoom.value,
      scrollX,
      scrollY,
      rotation: viewpointRotation,
      time,
      speed:
        last?.zoom === zoom.value && last.rotation === viewpointRotation
          ? (Math.hypot(scrollX - last.scrollX, scrollY - last.scrollY) *
              zoom.value) /
            // the first step after a rest
            Math.min(time - last.time, CHECK_INTERVAL)
          : Infinity,
    };
  }

  stop = () => {
    if (this.timer !== null) {
      this.ownerWindow?.clearTimeout(this.timer);
      this.timer = null;
    }
    this.ownerWindow = null;
    this.isFull = false;
    this.view = null;
    this.loading.clear();
    this.failed.clear();
    this.originals.clear();
    this.kept.clear();
  };

  private loadNeeded() {
    const { state, scene, ownerWindow, files, imageCache } = this.app;
    const { width, height, offsetLeft, offsetTop, zoom } = state;
    const elementsMap = scene.getNonDeletedElementsMap();
    /** with a part of the view more on each side */
    const createTest = (margin: number) =>
      createViewportBoxTest(
        {
          left: offsetLeft - width * margin,
          top: offsetTop - height * margin,
          right: offsetLeft + width * (1 + margin),
          bottom: offsetTop + height * (1 + margin),
        },
        state,
      );
    const isInView = createTest(0);
    const isNear = createTest(0.5);
    const now = performance.now();
    const inView = new Set<FileId>();
    const near = new Set<FileId>();
    this.kept.clear();
    for (const element of getInitializedImageElements(
      scene.getNonDeletedElements(),
    )) {
      const { id, fileId } = element;
      const [x1, y1, x2, y2] = getElementBounds(element, elementsMap);
      const { x, y } = this.app.elementRenderOffsets.get(id) ?? { x: 0, y: 0 };
      const bounds = [x1 + x, y1 + y, x2 + x, y2 + y] as const;
      if (
        isNear(bounds) ||
        id === state.croppingElementId ||
        state.selectedElementIds[id]
      ) {
        this.kept.add(fileId);
      }
      const thumbnail = getLoadedThumbnail(imageCache.get(fileId));
      if (
        !thumbnail ||
        !files[fileId] ||
        !this.canWait(files[fileId]) ||
        this.loading.has(fileId) ||
        now - (this.failed.get(fileId) ?? -Infinity) < RETRY_AFTER
      ) {
        continue;
      }
      const target = getImageTargetSize(
        element,
        zoom.value * ownerWindow.devicePixelRatio,
      );
      // the crop editor draws the image at its full size
      if (id === state.croppingElementId) {
        inView.add(fileId);
      } else if (
        // the sides of a thumbnail are rounded
        (target.width > thumbnail.naturalWidth + 1 ||
          target.height > thumbnail.naturalHeight + 1) &&
        isNear(bounds)
      ) {
        (isInView(bounds) ? inView : near).add(fileId);
      }
    }
    this.trim();
    this.isFull = false;
    let loads = Array.from(this.loading.values()).filter(
      ({ start }) => now - start < SLOW_LOAD,
    ).length;
    for (const fileId of new Set([...inView, ...near])) {
      if (loads >= MAX_LOADS) {
        this.isFull = true;
        // for loads that take too long
        this.schedule();
        break;
      }
      this.loading.set(fileId, { start: now, done: this.load(fileId) });
      loads++;
    }
  }

  /** Puts thumbnails back for originals that are far from the view. */
  private trim() {
    const { app } = this;
    for (const fileId of this.kept) {
      const original = this.originals.get(fileId);
      if (original) {
        this.originals.delete(fileId);
        this.originals.set(fileId, original);
      }
    }
    let bytes = 0;
    for (const original of this.originals.values()) {
      bytes += original.bytes;
    }
    if (bytes <= MAX_ORIGINAL_BYTES) {
      return;
    }
    const dropped = new Set<FileId>();
    for (const [fileId, original] of this.originals) {
      if (bytes <= MAX_ORIGINAL_BYTES * TRIM_TO) {
        break;
      }
      if (this.kept.has(fileId)) {
        continue;
      }
      this.originals.delete(fileId);
      bytes -= original.bytes;
      // else something else put another image there
      if (app.imageCache.get(fileId)?.image === original.image) {
        app.imageCache.set(fileId, original.thumbnailEntry);
        dropped.add(fileId);
      }
    }
    // A thumbnail is drawn with no bitmap. No repaint: nothing of them is on the
    // screen.
    for (const element of app.scene.getNonDeletedElements()) {
      if (
        element.type === "image" &&
        element.fileId &&
        dropped.has(element.fileId)
      ) {
        elementWithCanvasCache.delete(element);
      }
    }
  }

  /** resolves when no load of the file runs */
  waitFor = (fileId: FileId) => this.loading.get(fileId)?.done;

  private async load(fileId: FileId) {
    const { app } = this;
    const thumbnailEntry = app.imageCache.get(fileId)!;
    const { erroredFiles } = await updateImageCache({
      fileIds: [fileId],
      files: app.files,
      imageCache: app.imageCache,
      createImage: () => app.renderEnvironment.createImage(),
      rereadFile: app.props.rereadFile,
    });
    if (app.unmounted) {
      return;
    }
    this.loading.delete(fileId);
    if (
      erroredFiles.has(fileId) &&
      // else it was added again meanwhile, and that load worked
      app.imageCache.get(fileId)?.image instanceof Promise
    ) {
      this.failed.set(fileId, performance.now());
      app.imageCache.set(fileId, thumbnailEntry);
    } else {
      this.failed.delete(fileId);
      const image = app.imageCache.get(fileId)?.image;
      if (image && !(image instanceof Promise)) {
        this.originals.set(fileId, {
          bytes: getBinaryFileBlob(app.files[fileId]).size,
          thumbnailEntry,
          image,
        });
      }
    }
    for (const element of app.scene.getNonDeletedElements()) {
      if (element.type === "image" && element.fileId === fileId) {
        ShapeCache.delete(element);
        if (element.id === app.state.croppingElementId) {
          // each frame would draw the original
          delete app.imageCache.get(fileId)?.transitionStart;
        }
      }
    }
    if (app.spoilers.isFileHidden(fileId)) {
      app.spoilers.endCrossFade(fileId);
    }
    // A pan goes on with its last drawing: this only sends the photo to a worker.
    app.imagePlaceholderUpdateEmitter.trigger("panEnd");
    // while the view moves, `kept` is out of date
    if (!this.isMoving()) {
      if (this.isFull) {
        this.loadNeeded();
      } else {
        this.trim();
      }
    }
  }
}
