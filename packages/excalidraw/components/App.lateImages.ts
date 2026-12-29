import { createViewportBoxTest, isIOS, MIME_TYPES } from "@excalidraw/common";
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
/** The size of the files of all originals together. When a zoom needs more, the
 * photos that would be the least sharp get theirs, and the rest keep their
 * thumbnails: at the size where a thumbnail just gets too small, hundreds of
 * photos can be in the view. Above it, originals that are not needed give way to
 * their thumbnails. Chromium cleans up many of them in one frame, which can
 * take half a second, so it must not happen often there. */
export const MAX_ORIGINAL_BYTES = (isIOS ? 150 : 300) * 1000 * 1000;
/** They go until the size is this part of the limit. Else each new photo at the
 * limit would push out another one. */
const TRIM_TO = 0.75;
/** For a file whose size is not known: Safari gives 0 for a Blob that it has
 * lost. */
const UNKNOWN_BYTES = 5_000_000;
/** An original, also one that loads, gives way to that of another photo in the
 * view only when that one is this much less sharp. Else a small zoom could swap them again and again. */
const KEEP_FACTOR = 1.25;
/** ms until an original that did not load is tried again, while it is needed. Its
 * file can be back then, e.g. after a time offline. Twice as long after each
 * failure, up to `MAX_RETRY_DELAY`. */
const RETRY_DELAY = 10_000;
const MAX_RETRY_DELAY = 5 * 60_000;

/** Besides JPEG. GIF and SVG files need more than a still picture of one size. */
const LATE_TYPES: ReadonlySet<string> = new Set([
  MIME_TYPES.jfif,
  MIME_TYPES.png,
  MIME_TYPES.webp,
  MIME_TYPES.avif,
  MIME_TYPES.bmp,
]);

/** Below this size, a file that can be a logo or pixel art loads at once: its
 * thumbnail is less sharp, and saves almost nothing. */
const MIN_BYTES = 100_000;

type Load = {
  start: number;
  /** ends with `null` when the load is dropped */
  done: Promise<HTMLImageElement | null>;
  drop: () => void;
  isDropped: boolean;
};

/** a photo near the view that is drawn larger than its thumbnail */
type NeededPhoto = {
  fileId: FileId;
  bytes: number;
  isInView: boolean;
  /** how many times larger it is drawn */
  scale: number;
  /** Its last load failed, or the load takes long. It can take the place of
   * another photo only when it has loaded. */
  isStalled: boolean;
};

/**
 * MyOC: loads the original of a photo only when its thumbnail has too few pixels
 * for the view.
 *
 * The browser keeps the bytes of each `<img>` in memory, for as long as it
 * exists. So a photo whose file is there keeps the `<img>` of its thumbnail,
 * until it is on or near the screen and drawn larger than that. When all
 * originals would take too much, only those load that the view needs most, and
 * those that it did not need for the longest time go back to their thumbnail.
 * Exports and copies read the files, so they
 * always have the originals.
 */
export class AppLateImages {
  private loading = new Map<FileId, Load>();
  /** The originals that took the place of a thumbnail. The one that was near the
   * screen last is at the end. */
  private originals = new Map<
    FileId,
    { bytes: number; thumbnailEntry: ImageCacheEntry; image: HTMLImageElement }
  >();
  /** The size of each file that was loaded once, also after its original has
   * gone: Safari does not give it for a Blob that it has lost, and a guess that
   * is too low would load the same photo again and again. */
  private sizes = new Map<FileId, number>();
  /** They keep their thumbnail. */
  private failed = new Map<FileId, { retryAt: number; delay: number }>();
  private timer: number | null = null;
  private retryTimer: number | null = null;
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

  /** no original loads before this time */
  private heldUntil = 0;

  constructor(private app: App) {}

  /** Whether a file can keep its thumbnail for now. A JPEG thumbnail of another
   * type can have lost the transparency: it would draw a white box. */
  canWait = (file: BinaryFileData) => {
    const entry = this.app.imageCache.get(file.id);
    return (
      !!getLoadedThumbnail(entry) &&
      (file.mimeType === MIME_TYPES.jpg ||
        (LATE_TYPES.has(file.mimeType) &&
          entry!.mimeType !== MIME_TYPES.jpg &&
          !this.isSmall(file)))
    );
  };

  /** Safari gives 0 for a Blob that it has lost, also when the file is large. */
  private isSmall(file: BinaryFileData) {
    const { size } = getBinaryFileBlob(file);
    return size > 0 && size < MIN_BYTES;
  }

  /** Call it when the view or an element may have changed. */
  schedule = () => {
    if (this.app.sceneRenderer?.getStats().device) {
      // MyOC spike: it reads the files itself, in the size that it needs
      return;
    }
    const { ownerWindow } = this.app;
    if (this.ownerWindow !== ownerWindow) {
      // the last one can be closed, and then nothing in it ends
      this.leaveWindow();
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
    this.leaveWindow();
    this.failed.clear();
    this.originals.clear();
    this.sizes.clear();
    this.heldUntil = 0;
  };

  /** For a page that was hidden. Loads can fail there, or never end. */
  retryNow = () => {
    this.failed.clear();
    this.dropLoads();
    this.schedule();
  };

  /** For a page that the browser took memory from: all originals go back to
   * their thumbnails, and those that the view needs load from their files, `delay`
   * ms later. */
  reload = (delay = 0) => {
    this.heldUntil = performance.now() + delay;
    this.trim(new Set(), 0);
    this.app.imagePlaceholderUpdateEmitter.trigger();
    this.retryNow();
  };

  private leaveWindow() {
    for (const timer of [this.timer, this.retryTimer]) {
      if (timer !== null) {
        this.ownerWindow?.clearTimeout(timer);
      }
    }
    this.timer = null;
    this.retryTimer = null;
    this.ownerWindow = null;
    this.view = null;
    this.dropLoads();
  }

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
    const needed = new Map<FileId, NeededPhoto>();
    let retryAt = Infinity;
    for (const element of getInitializedImageElements(
      scene.getNonDeletedElements(),
    )) {
      const { id, fileId } = element;
      const [x1, y1, x2, y2] = getElementBounds(element, elementsMap);
      const { x, y } = this.app.elementRenderOffsets.get(id) ?? { x: 0, y: 0 };
      const bounds = [x1 + x, y1 + y, x2 + x, y2 + y] as const;
      // the crop editor draws the image at its full size
      const isCropped = id === state.croppingElementId;
      if (!isCropped && !isNear(bounds)) {
        continue;
      }
      const original = this.originals.get(fileId);
      const file = files[fileId];
      const thumbnail = getLoadedThumbnail(
        original?.thumbnailEntry ?? imageCache.get(fileId),
      );
      if (!thumbnail || !file || (!original && !this.canWait(file))) {
        continue;
      }
      const target = getImageTargetSize(
        element,
        zoom.value * ownerWindow.devicePixelRatio,
      );
      if (
        !isCropped &&
        // the sides of a thumbnail are rounded
        target.width <= thumbnail.naturalWidth + 1 &&
        target.height <= thumbnail.naturalHeight + 1
      ) {
        continue;
      }
      const failure = this.failed.get(fileId);
      if (failure && failure.retryAt > now) {
        retryAt = Math.min(retryAt, failure.retryAt);
        continue;
      }
      const other = needed.get(fileId);
      const scale = isCropped
        ? Infinity
        : Math.max(
            target.width / thumbnail.naturalWidth,
            target.height / thumbnail.naturalHeight,
          );
      needed.set(fileId, {
        fileId,
        bytes:
          this.sizes.get(fileId) ||
          getBinaryFileBlob(file).size ||
          UNKNOWN_BYTES,
        isStalled: this.isStalled(fileId, now),
        isInView: !!other?.isInView || isCropped || isInView(bounds),
        scale: Math.max(other?.scale ?? 0, scale),
      });
    }
    const photos = [...needed.values()];
    const chosen = new Set([
      ...this.choose(photos),
      ...this.choose(photos.filter(({ isStalled }) => !isStalled)),
    ]);
    const missing = [...chosen].filter(
      ({ fileId }) => !this.originals.has(fileId),
    );
    this.trim(
      new Set([...chosen].map(({ fileId }) => fileId)),
      MAX_ORIGINAL_BYTES - missing.reduce((sum, { bytes }) => sum + bytes, 0),
    );
    if (now < this.heldUntil) {
      this.scheduleRetry(this.heldUntil - now);
      return;
    }
    let loads = Array.from(this.loading.values()).filter(
      ({ start }) => now - start < SLOW_LOAD,
    ).length;
    for (const { fileId } of missing) {
      if (this.loading.has(fileId)) {
        continue;
      }
      if (loads >= MAX_LOADS) {
        // the end of a load looks again too, but a load can take too long
        this.schedule();
        break;
      }
      this.startLoad(fileId);
      loads++;
    }
    // a load that takes long gives its place to others from then on
    for (const { start } of this.loading.values()) {
      if (now - start < SLOW_LOAD) {
        retryAt = Math.min(retryAt, start + SLOW_LOAD);
      }
    }
    this.scheduleRetry(retryAt - now);
  }

  private isStalled(fileId: FileId, now: number) {
    const load = this.loading.get(fileId);
    return this.failed.has(fileId) || (!!load && now - load.start >= SLOW_LOAD);
  }

  /** The photos whose originals fit into the limit, the most needed first: those
   * in the view, and of these the ones that would be the least sharp. */
  private choose(needed: NeededPhoto[]) {
    const weigh = ({ fileId, scale }: NeededPhoto) =>
      scale *
      (this.originals.has(fileId) || this.loading.has(fileId)
        ? KEEP_FACTOR
        : 1);
    // no `-` for the scale: it is infinite in the crop editor
    needed.sort(
      (a, b) =>
        Number(b.isInView) - Number(a.isInView) ||
        Number(weigh(b) > weigh(a)) - Number(weigh(b) < weigh(a)),
    );
    let bytes = 0;
    return needed.filter((photo, index) => {
      // one photo always loads, also when it is larger than the limit
      const isChosen = index === 0 || bytes + photo.bytes <= MAX_ORIGINAL_BYTES;
      bytes += isChosen ? photo.bytes : 0;
      return isChosen;
    });
  }

  /** A user who only looks at the board gives no other reason to look again. */
  private scheduleRetry(delay: number) {
    if (this.retryTimer !== null) {
      this.ownerWindow!.clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    if (delay < Infinity) {
      this.retryTimer = this.ownerWindow!.setTimeout(() => {
        this.retryTimer = null;
        this.schedule();
      }, delay);
    }
  }

  /** Puts thumbnails back for originals that the view does not need. */
  private trim(kept: ReadonlySet<FileId>, maxBytes = MAX_ORIGINAL_BYTES) {
    const { app, originals } = this;
    for (const fileId of kept) {
      const original = originals.get(fileId);
      if (original) {
        originals.delete(fileId);
        originals.set(fileId, original);
      }
    }
    let bytes = 0;
    for (const original of originals.values()) {
      bytes += original.bytes;
    }
    if (bytes <= maxBytes) {
      return;
    }
    const dropped = new Set<FileId>();
    for (const [fileId, original] of originals) {
      if (bytes <= maxBytes * TRIM_TO) {
        break;
      }
      if (kept.has(fileId)) {
        continue;
      }
      originals.delete(fileId);
      bytes -= original.bytes;
      // else something else put another image there
      if (app.imageCache.get(fileId)?.image === original.image) {
        app.imageCache.set(fileId, original.thumbnailEntry);
        app.zoomRedraw.forgetImage(original.image);
        dropped.add(fileId);
      }
    }
    if (dropped.size === 0) {
      return;
    }
    // A thumbnail is drawn with no bitmap.
    for (const element of app.scene.getNonDeletedElements()) {
      if (
        element.type === "image" &&
        element.fileId &&
        dropped.has(element.fileId)
      ) {
        // for a bitmap on the screen, which `delete` keeps
        elementWithCanvasCache.invalidate(element);
        elementWithCanvasCache.delete(element);
      }
    }
    // Some can be on the screen, e.g. after a zoom out. A pan goes on with its last
    // drawing.
    app.imagePlaceholderUpdateEmitter.trigger("panEnd");
  }

  /** Loads the original of a file that still shows its thumbnail. Resolves to
   * `null` for a file that does not load late. The cache can have the thumbnail
   * again by then, when the originals take too much. */
  loadNow = async (fileId: FileId): Promise<HTMLImageElement | null> => {
    const file = this.app.files[fileId];
    if (!this.loading.has(fileId) && (!file || !this.canWait(file))) {
      return null;
    }
    let load: Load;
    let image: HTMLImageElement | null;
    do {
      load = this.startLoad(fileId);
      image = await load.done;
    } while (load.isDropped && !this.app.unmounted);
    if (!image && !this.app.unmounted) {
      throw new Error("The original of the image could not be loaded.");
    }
    return image;
  };

  private startLoad(fileId: FileId) {
    let load = this.loading.get(fileId);
    if (!load) {
      let drop = () => {};
      const dropped = new Promise<null>((resolve) => {
        drop = () => resolve(null);
      });
      load = {
        start: performance.now(),
        done: dropped,
        drop,
        isDropped: false,
      };
      this.loading.set(fileId, load);
      load.done = Promise.race([this.load(fileId, load), dropped]);
    }
    return load;
  }

  /** They can go on, but change nothing any more. */
  private dropLoads() {
    for (const load of this.loading.values()) {
      load.isDropped = true;
      load.drop();
    }
    this.loading.clear();
  }

  private async load(
    fileId: FileId,
    load: Load,
  ): Promise<HTMLImageElement | null> {
    const { app } = this;
    const thumbnailEntry = app.imageCache.get(fileId)!;
    // not the cache of the editor: this load can be dropped meanwhile
    const cache: AppClassProperties["imageCache"] = new Map([
      [fileId, thumbnailEntry],
    ]);
    const { erroredFiles } = await updateImageCache({
      fileIds: [fileId],
      files: app.files,
      imageCache: cache,
      createImage: () => app.renderEnvironment.createImage(),
      rereadFile: app.props.rereadFile,
    });
    const entry = cache.get(fileId)!;
    const original =
      erroredFiles.has(fileId) || entry.image instanceof Promise
        ? null
        : entry.image;
    if (app.unmounted || load.isDropped) {
      return original;
    }
    this.loading.delete(fileId);
    if (!original) {
      const delay = Math.min(
        (this.failed.get(fileId)?.delay ?? RETRY_DELAY / 2) * 2,
        MAX_RETRY_DELAY,
      );
      this.failed.set(fileId, { delay, retryAt: performance.now() + delay });
    } else {
      this.failed.delete(fileId);
      // else something else put another image there
      if (app.imageCache.get(fileId) === thumbnailEntry) {
        app.imageCache.set(fileId, entry);
        const bytes =
          // what was read: Safari gives 0 for a Blob that it has lost
          entry.blob?.size || original.naturalWidth * original.naturalHeight;
        this.sizes.set(fileId, bytes);
        this.originals.set(fileId, {
          bytes,
          thumbnailEntry,
          image: original,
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
    // else the next look comes when it rests
    if (!this.isMoving()) {
      this.loadNeeded();
    }
    return original;
  }
}
