import { createViewportBoxTest, MIME_TYPES } from "@excalidraw/common";
import {
  getElementBounds,
  getInitializedImageElements,
  getLoadedThumbnail,
  ShapeCache,
  updateImageCache,
} from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import { getImageTargetSize } from "../renderer/zoomRedraw";

import type App from "./App";
import type { BinaryFileData } from "../types";

/** ms between two looks at the view */
const CHECK_INTERVAL = 100;
/** Originals load when the view moved less than this many px on screen since the
 * last look. In a faster pan they would make it stutter, and the photos are gone
 * before they are sharp. */
const MAX_MOVE = 50;

/**
 * MyOC: loads the original of a photo only when its thumbnail has too few pixels
 * for the view.
 *
 * The browser keeps the bytes of each `<img>` in memory, for as long as it
 * exists. So a photo whose file is there keeps the `<img>` of its thumbnail,
 * until it is on or near the screen and drawn larger than that. It then keeps
 * the original. Exports and copies read the files, so they always have the
 * originals.
 */
export class AppLateImages {
  private loading = new Set<FileId>();
  /** they keep their thumbnail */
  private failed = new Set<FileId>();
  private timer: { id: number; window: Window } | null = null;

  constructor(private app: App) {}

  /** Whether a file can keep its thumbnail for now. Only a JPEG: the others can
   * be transparent, and their thumbnail can have a background. */
  canWait = ({ id, mimeType }: Pick<BinaryFileData, "id" | "mimeType">) =>
    mimeType === MIME_TYPES.jpg &&
    !!getLoadedThumbnail(this.app.imageCache.get(id));

  /** Call it when the view or an element may have changed. */
  schedule = () => {
    const { ownerWindow } = this.app;
    if (this.timer?.window === ownerWindow) {
      return;
    }
    if (this.timer) {
      // that window can be closed, and then nothing in it ends
      this.stop();
    }
    const { zoom, scrollX, scrollY } = this.app.state;
    this.timer = {
      window: ownerWindow,
      id: ownerWindow.setTimeout(() => {
        this.timer = null;
        const { state } = this.app;
        const move =
          Math.hypot(state.scrollX - scrollX, state.scrollY - scrollY) *
          zoom.value;
        if (state.zoom.value === zoom.value && move < MAX_MOVE) {
          this.loadNeeded();
        } else {
          this.schedule();
        }
      }, CHECK_INTERVAL),
    };
  };

  stop = () => {
    this.timer?.window.clearTimeout(this.timer.id);
    this.timer = null;
    this.loading.clear();
    this.failed.clear();
  };

  private loadNeeded() {
    const { state, scene, ownerWindow, files, imageCache } = this.app;
    const { width, height, offsetLeft, offsetTop, zoom } = state;
    const elementsMap = scene.getNonDeletedElementsMap();
    // with half a view more on each side
    const isNear = createViewportBoxTest(
      {
        left: offsetLeft - width / 2,
        top: offsetTop - height / 2,
        right: offsetLeft + width * 1.5,
        bottom: offsetTop + height * 1.5,
      },
      state,
    );
    for (const element of getInitializedImageElements(
      scene.getNonDeletedElements(),
    )) {
      const { id, fileId } = element;
      const thumbnail = getLoadedThumbnail(imageCache.get(fileId));
      if (
        !thumbnail ||
        !files[fileId] ||
        !this.canWait(files[fileId]) ||
        this.loading.has(fileId) ||
        this.failed.has(fileId)
      ) {
        continue;
      }
      const target = getImageTargetSize(
        element,
        zoom.value * ownerWindow.devicePixelRatio,
      );
      const [x1, y1, x2, y2] = getElementBounds(element, elementsMap);
      const { x, y } = this.app.elementRenderOffsets.get(id) ?? { x: 0, y: 0 };
      if (
        // the crop editor draws the image at its full size
        id === state.croppingElementId ||
        // the sides of a thumbnail are rounded
        ((target.width > thumbnail.naturalWidth + 1 ||
          target.height > thumbnail.naturalHeight + 1) &&
          isNear([x1 + x, y1 + y, x2 + x, y2 + y]))
      ) {
        this.load(fileId);
      }
    }
  }

  private async load(fileId: FileId) {
    const { app } = this;
    const thumbnailEntry = app.imageCache.get(fileId)!;
    this.loading.add(fileId);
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
    if (erroredFiles.has(fileId)) {
      this.failed.add(fileId);
      app.imageCache.set(fileId, thumbnailEntry);
    }
    for (const element of app.scene.getNonDeletedElements()) {
      if (element.type === "image" && element.fileId === fileId) {
        ShapeCache.delete(element);
        if (element.id === app.state.croppingElementId) {
          // each frame would draw the original
          app.spoilers.endCrossFade(fileId);
        }
      }
    }
    if (app.spoilers.isFileHidden(fileId)) {
      app.spoilers.endCrossFade(fileId);
    }
    // the same picture with more detail
    app.imagePlaceholderUpdateEmitter.trigger("sharpness");
  }
}
