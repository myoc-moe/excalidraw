import { EVENT, isAndroid, isIOS } from "@excalidraw/common";
import {
  decodeGifFramesQueued,
  elementWithCanvasCache,
  getInitializedImageElements,
} from "@excalidraw/element";

import { MAX_SAMPLES, pictureLoss } from "../renderer/pictureLoss";

import type App from "./App";

/** ms from one look at the pictures to the next */
const CHECK_INTERVAL = 2_000;
/** the same after a loss: the next one can follow soon */
const FAST_CHECK_INTERVAL = 300;
/** ms until an image that is still empty after a new draw is drawn again. It can
 * be transparent, so twice as long each time, up to `MAX_RETRY_DELAY`. */
const RETRY_DELAY = 5_000;
const MAX_RETRY_DELAY = 5 * 60_000;

/**
 * MyOC: brings back photos that the browser has emptied, and keeps less in memory
 * while the page is in the background.
 *
 * The editor keeps a picture of each element, and copies of photos for each zoom
 * level. When WebKit empties them (see `PictureLoss`), no zoom or pan brings the
 * photos back: the empty pictures count as sharp.
 */
export class AppLostPictures {
  private timer: { id: number; window: Window } | null = null;
  /** ids of elements whose picture was empty while the others were not */
  private emptyImages = new Map<string, { retryAt: number; delay: number }>();
  /** the first image of the next check, when there are too many for one */
  private offset = 0;

  constructor(private app: App) {}

  /** Call it on mount. Returns the function to call on unmount. */
  start() {
    if (!isIOS && !isAndroid) {
      return () => {};
    }
    const { ownerDocument } = this.app;
    const onVisibilityChange = () => {
      if (ownerDocument.visibilityState === "hidden") {
        this.goToBackground();
      } else {
        this.comeBack();
      }
    };
    ownerDocument.addEventListener(EVENT.VISIBILITY_CHANGE, onVisibilityChange);
    const removeEditor = isIOS
      ? pictureLoss.addEditor(this.drawAgain, ownerDocument)
      : null;
    this.schedule();
    return () => {
      ownerDocument.removeEventListener(
        EVENT.VISIBILITY_CHANGE,
        onVisibilityChange,
      );
      removeEditor?.();
      this.clearTimer();
    };
  }

  /** The pictures can go at any time, also while nobody touches the page. */
  private schedule() {
    const { ownerWindow, ownerDocument } = this.app;
    this.clearTimer();
    // only WebKit empties the pictures of a page without an event
    if (!isIOS || ownerDocument.visibilityState === "hidden") {
      return;
    }
    this.timer = {
      window: ownerWindow,
      id: ownerWindow.setTimeout(
        () => {
          try {
            this.check(false);
          } finally {
            this.schedule();
          }
        },
        pictureLoss.isRecent() ? FAST_CHECK_INTERVAL : CHECK_INTERVAL,
      ),
    };
  }

  private clearTimer() {
    if (this.timer) {
      this.timer.window.clearTimeout(this.timer.id);
      this.timer = null;
    }
  }

  private isBusy() {
    const { state, canvasLayers, zoomRedraw } = this.app;
    return (
      state.shouldCacheIgnoreZoom ||
      state.cursorButton === "down" ||
      !!state.newElement ||
      !!state.croppingElementId ||
      canvasLayers.isPanning() ||
      zoomRedraw.hasPending()
    );
  }

  /** the images on screen that have a picture */
  private getImages() {
    const { visibleElements, imageCache } = this.app;
    return getInitializedImageElements(visibleElements).flatMap((element) => {
      const image = imageCache.get(element.fileId)?.image;
      const entry = elementWithCanvasCache.get(element);
      return image && entry && !(image instanceof Promise)
        ? [{ element, image, entry }]
        : [];
    });
  }

  private check(isReturn: boolean) {
    const { app } = this;
    const now = performance.now();
    const all = this.getImages();
    this.offset = this.offset < all.length ? this.offset : 0;
    // in a gesture, only a loss of all counts
    let images: typeof all = [];
    if (!this.isBusy()) {
      images = all.slice(this.offset, this.offset + MAX_SAMPLES);
      this.offset += MAX_SAMPLES;
    }
    const result = pictureLoss.check(
      images.map(({ entry }) => entry.canvas),
      app.ownerDocument,
      isReturn,
    );
    if (!result) {
      return;
    }
    if (result.isAll) {
      if (!result.isFirst) {
        return;
      }
      app.props.onPicturesLost?.({ images: all.length, isAll: true, isReturn });
      return;
    }
    let cameBack = 0;
    let isRedrawNeeded = false;
    images.forEach(({ element, image }, index) => {
      const known = this.emptyImages.get(element.id);
      if (!result.empty[index]) {
        if (known) {
          this.emptyImages.delete(element.id);
          cameBack++;
        }
        return;
      }
      if (
        app.zoomRedraw.isTransparent(image) ||
        (known && now < known.retryAt)
      ) {
        return;
      }
      const delay = known
        ? Math.min(2 * known.delay, MAX_RETRY_DELAY)
        : RETRY_DELAY;
      this.emptyImages.set(element.id, { delay, retryAt: now + delay });
      elementWithCanvasCache.remove(element);
      app.zoomRedraw.forgetImage(image);
      isRedrawNeeded = true;
    });
    if (cameBack) {
      app.props.onPicturesLost?.({ images: cameBack, isAll: false, isReturn });
    }
    if (isRedrawNeeded) {
      app.imagePlaceholderUpdateEmitter.trigger("content");
    }
  }

  /** from the files, the large images from their previews first */
  private drawAgain = (delay: number) => {
    const { app } = this;
    this.emptyImages.clear();
    app.zoomRedraw.forget(delay);
    app.canvasLayers.reset();
    for (const canvas of [app.canvas, app.interactiveCanvas]) {
      if (canvas) {
        // gives it new memory
        // eslint-disable-next-line no-self-assign
        canvas.width = canvas.width;
      }
    }
    app.lateImages.reload(delay);
    this.decodeGifs(delay);
    app.scene.triggerUpdate();
    app.imagePlaceholderUpdateEmitter.trigger("content");
  };

  /** Their frames are canvases too. The still image shows until then. */
  private decodeGifs(delay: number) {
    const { app } = this;
    for (const [fileId, entry] of app.imageCache) {
      const { gif, blob } = entry;
      if (!gif || !blob) {
        continue;
      }
      const still = { ...entry, gif: undefined };
      app.imageCache.set(fileId, still);
      app.ownerWindow.setTimeout(async () => {
        // else the editor has closed, or something else put another image there
        const isCurrent = () => app.imageCache.get(fileId) === still;
        if (!isCurrent()) {
          return;
        }
        const decoded = await decodeGifFramesQueued(blob).catch(() => null);
        if (isCurrent()) {
          app.imageCache.set(
            fileId,
            decoded
              ? { ...still, gif: decoded }
              : // the user can load it again
                { ...still, gifDecodeStatus: "deferred" },
          );
          app.handleImageCacheUpdate(fileId);
        }
      }, delay);
    }
  }

  /** A page in the background that takes much memory is the first to be stopped.
   * The pictures of the last draw stay, so that nothing blinks on the way
   * back. */
  private goToBackground() {
    this.clearTimer();
    elementWithCanvasCache.freeUnseen();
    // stops the workers too
    this.app.zoomRedraw.destroy();
  }

  private comeBack() {
    if (isIOS) {
      this.check(true);
      this.schedule();
    }
    this.app.lateImages.retryNow();
    this.app.imagePlaceholderUpdateEmitter.trigger("content");
  }
}
