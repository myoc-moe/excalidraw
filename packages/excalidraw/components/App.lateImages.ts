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
import type { AppClassProperties, BinaryFileData, BinaryFiles } from "../types";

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
/** The guess for a medium copy that was not read yet. */
const COPY_BYTES = 300_000;
/** ms until the host is asked again for a medium copy that it did not have: it can
 * make one meanwhile */
const NO_COPY_DELAY = 10_000;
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
  isDropped: boolean;
};

/** a photo near the view that is drawn larger than its thumbnail */
type NeededPhoto = {
  fileId: FileId;
  bytes: number;
  isInView: boolean;
  /** how many times larger it is drawn */
  scale: number;
  /** No element draws it larger than a medium copy can be. */
  isCopyEnough: boolean;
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
 *
 * With `props.mediumImages`, a medium copy of the host takes the place of the
 * original while it has enough pixels. It is much smaller, so many more fit.
 */
export class AppLateImages {
  private loading = new Map<FileId, Load>();
  /** The originals that took the place of a thumbnail, and the medium copies
   * that did (`isCopy`). The one that was near the screen last is at the end. */
  private originals = new Map<
    FileId,
    {
      bytes: number;
      thumbnailEntry: ImageCacheEntry;
      image: HTMLImageElement;
      isCopy: boolean;
    }
  >();
  /** the files that the host has no medium copy of, and until when that counts */
  private withoutCopy = new Map<FileId, number>();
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
    if (this.app.canvasLayers.backend) {
      // it decodes the files itself, with no `<img>` for them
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
    this.withoutCopy.clear();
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

  /** For a `SceneBackend`, which loads the files itself: no original stays, and
   * none that loads comes. */
  release = () => {
    this.leaveWindow();
    this.trim(new Set(), 0);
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
    /** the medium copies on the canvas that are near the view */
    const copies = new Set<FileId>();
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
      if (original?.isCopy) {
        // it is sharper than the thumbnail, also when its original does not fit
        // or does not load
        copies.add(fileId);
      }
      const other = needed.get(fileId);
      const isCopyEnough =
        !isCropped &&
        (other?.isCopyEnough ?? true) &&
        this.isCopyEnough(target, fileId, now);
      const failure = this.failed.get(fileId);
      if (!isCopyEnough && failure && failure.retryAt > now) {
        retryAt = Math.min(retryAt, failure.retryAt);
        continue;
      }
      const scale = isCropped
        ? Infinity
        : Math.max(
            target.width / thumbnail.naturalWidth,
            target.height / thumbnail.naturalHeight,
          );
      needed.set(fileId, {
        fileId,
        bytes: this.getBytes(file, isCopyEnough),
        isCopyEnough,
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
    const missing = [...chosen].filter(({ fileId, isCopyEnough }) => {
      const original = this.originals.get(fileId);
      return !original || (original.isCopy && !isCopyEnough);
    });
    this.trim(
      new Set([...copies, ...[...chosen].map(({ fileId }) => fileId)]),
      MAX_ORIGINAL_BYTES - missing.reduce((sum, { bytes }) => sum + bytes, 0),
    );
    if (now < this.heldUntil) {
      this.scheduleRetry(this.heldUntil - now);
      return;
    }
    let loads = Array.from(this.loading.values()).filter(
      ({ start }) => now - start < SLOW_LOAD,
    ).length;
    for (const { fileId, isCopyEnough } of missing) {
      if (this.loading.has(fileId)) {
        continue;
      }
      if (loads >= MAX_LOADS) {
        // the end of a load looks again too, but a load can take too long
        this.schedule();
        break;
      }
      this.startLoad(fileId, isCopyEnough);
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

  /** Whether a medium copy has the pixels for `target`, and the host can have one.
   * An original that is loaded stays. */
  private isCopyEnough(
    target: { width: number; height: number },
    fileId: FileId,
    now: number,
  ) {
    const { mediumImages } = this.app.props;
    const original = this.originals.get(fileId);
    return (
      !!mediumImages &&
      Math.max(target.width, target.height) <= mediumImages.maxSide &&
      (original
        ? original.isCopy
        : (this.withoutCopy.get(fileId) ?? -Infinity) <= now)
    );
  }

  /** the size of what the photo needs: its medium copy or its original */
  private getBytes(file: BinaryFileData, isCopyEnough: boolean) {
    const fileId = file.id as FileId;
    const bytes =
      this.sizes.get(fileId) || getBinaryFileBlob(file).size || UNKNOWN_BYTES;
    return isCopyEnough
      ? this.originals.get(fileId)?.bytes ?? Math.min(COPY_BYTES, bytes)
      : bytes;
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

  private startLoad(fileId: FileId, isCopy: boolean) {
    if (!this.loading.has(fileId)) {
      const load = { start: performance.now(), isDropped: false };
      this.loading.set(fileId, load);
      if (isCopy) {
        this.loadCopy(fileId, load);
      } else {
        this.load(fileId, load, this.app.files);
      }
    }
  }

  /** They can go on, but change nothing any more. */
  private dropLoads() {
    for (const load of this.loading.values()) {
      load.isDropped = true;
    }
    this.loading.clear();
  }

  /** Without a copy that opens, the next look loads the original. */
  private async loadCopy(fileId: FileId, load: Load) {
    const { app } = this;
    const file = app.files[fileId];
    const shownEntry = app.imageCache.get(fileId);
    let copy: Blob | null = null;
    try {
      copy = (await app.props.mediumImages?.read(file)) ?? null;
    } catch (error) {
      console.warn("Could not read the medium copy of an image", error);
    }
    if (app.unmounted || load.isDropped) {
      return;
    }
    if (
      app.files[fileId] !== file ||
      app.imageCache.get(fileId) !== shownEntry
    ) {
      // the copy can be of a file that was replaced
      this.endLoad(fileId);
      return;
    }
    if (!copy) {
      this.endLoadWithoutCopy(fileId);
      return;
    }
    const { dataURL, ...metadata } = file;
    await this.load(fileId, load, {
      [fileId]: { ...metadata, blob: copy },
    });
  }

  private endLoadWithoutCopy(fileId: FileId) {
    this.withoutCopy.set(fileId, performance.now() + NO_COPY_DELAY);
    this.endLoad(fileId);
  }

  private endLoad(fileId: FileId) {
    this.loading.delete(fileId);
    // else the next look comes when it rests
    if (!this.isMoving()) {
      this.loadNeeded();
    }
  }

  /** `files` are those of the editor, or the medium copy in place of the file. */
  private async load(fileId: FileId, load: Load, files: BinaryFiles) {
    const { app } = this;
    const isCopy = files !== app.files;
    const shownEntry = app.imageCache.get(fileId)!;
    // the one of a medium copy that is on the canvas
    const thumbnailEntry =
      this.originals.get(fileId)?.thumbnailEntry ?? shownEntry;
    // Not the cache of the editor: this load can be dropped meanwhile. A medium
    // copy goes on until the original is ready, as a thumbnail does.
    const cache: AppClassProperties["imageCache"] = new Map([
      [fileId, { ...shownEntry, isPlaceholder: true }],
    ]);
    const { erroredFiles } = await updateImageCache({
      fileIds: [fileId],
      files,
      imageCache: cache,
      createImage: () => app.renderEnvironment.createImage(),
      rereadFile: isCopy ? undefined : app.props.rereadFile,
    });
    const entry = cache.get(fileId)!;
    const image =
      erroredFiles.has(fileId) || entry.image instanceof Promise
        ? null
        : entry.image;
    if (app.unmounted || load.isDropped) {
      return;
    }
    if (!image && isCopy) {
      this.endLoadWithoutCopy(fileId);
      return;
    }
    if (!image) {
      const delay = Math.min(
        (this.failed.get(fileId)?.delay ?? RETRY_DELAY / 2) * 2,
        MAX_RETRY_DELAY,
      );
      this.failed.set(fileId, { delay, retryAt: performance.now() + delay });
    } else {
      if (!isCopy) {
        this.failed.delete(fileId);
      }
      const current = app.imageCache.get(fileId);
      // Else something else put another image there. A copy can have gone back to
      // its thumbnail.
      if (current === shownEntry || current === thumbnailEntry) {
        app.imageCache.set(fileId, entry);
        const bytes =
          // what was read: Safari gives 0 for a Blob that it has lost
          entry.blob?.size || image.naturalWidth * image.naturalHeight;
        if (!isCopy) {
          this.sizes.set(fileId, bytes);
          this.withoutCopy.delete(fileId);
        }
        this.originals.set(fileId, { bytes, thumbnailEntry, image, isCopy });
        if (
          current !== thumbnailEntry &&
          !(shownEntry.image instanceof Promise)
        ) {
          app.zoomRedraw.forgetImage(shownEntry.image);
        }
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
    this.endLoad(fileId);
  }
}
