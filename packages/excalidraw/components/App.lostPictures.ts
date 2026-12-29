import { EVENT, isAndroid, isIOS } from "@excalidraw/common";
import {
  elementWithCanvasCache,
  getInitializedImageElements,
} from "@excalidraw/element";

import type { ExcalidrawElement } from "@excalidraw/element/types";

import { imageWorkerLimit } from "../renderer/imageWorkerLimit";
import { PictureCheck } from "../renderer/lostPictures";

import type App from "./App";

/** ms without a change of the canvas before its pictures are looked at */
const REST = 500;
/** Repairs in `REPAIR_PERIOD` ms. When the browser empties the new pictures too,
 * more of them would only take more memory. */
const MAX_REPAIRS = 3;
const REPAIR_PERIOD = 60_000;

/**
 * MyOC: draws the board again when the browser has emptied its pictures.
 *
 * The editor keeps a picture of each element, and copies of photos for each zoom
 * level. When WebKit empties them (see `PictureCheck`), the photos are gone, and
 * no zoom or pan brings them back: the empty pictures count as sharp.
 */
export class AppLostPictures {
  private pictureCheck: PictureCheck | null = null;
  private timer: { id: number; window: Window } | null = null;
  private repairs: number[] = [];
  private drawnAgain = new WeakSet<ExcalidrawElement>();
  /** images that were empty after a repair too: nothing is lost there */
  private transparent = new WeakSet<ExcalidrawElement>();

  constructor(private app: App) {}

  /** Call it on mount. Returns the function to call on unmount. */
  start() {
    const { ownerDocument } = this.app;
    if (!isIOS && !isAndroid) {
      return () => {};
    }
    const onVisibilityChange = () => {
      if (ownerDocument.visibilityState === "hidden") {
        this.freeUnseen();
      } else {
        this.check();
        this.app.lateImages.retryNow();
        this.app.imagePlaceholderUpdateEmitter.trigger("content");
      }
    };
    ownerDocument.addEventListener(EVENT.VISIBILITY_CHANGE, onVisibilityChange);
    const stopListening = this.app.imagePlaceholderUpdateEmitter.on(
      this.schedule,
    );
    return () => {
      ownerDocument.removeEventListener(
        EVENT.VISIBILITY_CHANGE,
        onVisibilityChange,
      );
      stopListening();
      this.clearTimer();
      this.pictureCheck = null;
    };
  }

  /** Call it when the canvas may have changed. */
  schedule = (delay: unknown = REST) => {
    // only WebKit has emptied pictures of a page that is in front
    if (!isIOS) {
      return;
    }
    this.pictureCheck ??= new PictureCheck(this.app.ownerDocument);
    this.clearTimer();
    const { ownerWindow } = this.app;
    this.timer = {
      window: ownerWindow,
      id: ownerWindow.setTimeout(
        () => {
          this.timer = null;
          if (this.isBusy()) {
            this.schedule();
          } else {
            this.check();
          }
        },
        typeof delay === "number" ? delay : REST,
      ),
    };
  };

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
      canvasLayers.isPanning() ||
      !!state.newElement ||
      zoomRedraw.hasPending()
    );
  }

  private getShownImages() {
    const { visibleElements, imageCache } = this.app;
    return getInitializedImageElements(visibleElements).filter((element) => {
      const image = imageCache.get(element.fileId)?.image;
      return image && !(image instanceof Promise);
    });
  }

  private check() {
    if (!this.pictureCheck) {
      return;
    }
    let result;
    try {
      result = this.pictureCheck.find(
        this.getShownImages().flatMap((element) =>
          this.transparent.has(element)
            ? []
            : elementWithCanvasCache.get(element) ?? [],
        ),
      );
    } catch {
      // no memory is left for a canvas, and a draw reports that
      return;
    }
    const { checked, empty, isAll } = result;
    if (!isAll && empty.every(({ element }) => this.drawnAgain.has(element))) {
      empty.forEach(({ element }) => this.transparent.add(element));
      return;
    }
    const now = performance.now();
    this.repairs = this.repairs.filter((time) => now - time < REPAIR_PERIOD);
    if (this.repairs.length >= MAX_REPAIRS) {
      this.schedule(this.repairs[0] + REPAIR_PERIOD - now);
      return;
    }
    this.repairs.push(now);
    if (isAll) {
      // says nothing about the images
      this.transparent = new WeakSet();
    } else {
      empty.forEach(({ element }) => this.drawnAgain.add(element));
    }
    this.repair();
    this.app.props.onPicturesLost?.({
      images: checked,
      emptyImages: empty.length,
      isAll,
    });
  }

  /** Draws everything again, from the files. */
  private repair() {
    const { app } = this;
    elementWithCanvasCache.clear();
    imageWorkerLimit.onLostPictures();
    app.zoomRedraw.forget();
    app.canvasLayers.reset();
    for (const canvas of [app.canvas, app.interactiveCanvas]) {
      if (canvas) {
        // gives it new memory
        // eslint-disable-next-line no-self-assign
        canvas.width = canvas.width;
      }
    }
    this.pictureCheck!.mark();
    app.lateImages.reload();
    app.scene.triggerUpdate();
    app.imagePlaceholderUpdateEmitter.trigger("content");
  }

  /** A page in the background that takes much memory is the first to be
   * stopped. What the screen shows stays, so that nothing blinks on the way
   * back. */
  private freeUnseen() {
    this.clearTimer();
    elementWithCanvasCache.freeUnseen();
    this.app.zoomRedraw.destroy();
  }
}
