import { MIME_TYPES, viewportBoxToSceneBounds } from "@excalidraw/common";
import {
  getInitializedImageElements,
  isElementInViewBounds,
  ShapeCache,
  updateImageCache,
} from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import { getImageTargetSize } from "../renderer/zoomRedraw";

import type App from "./App";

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
 * until it is on or near the screen and drawn larger than that. Exports and
 * copies read the files, so they always have the originals.
 */
export class AppLateImages {
  private loading = new Set<FileId>();
  private timer: { id: number; window: Window } | null = null;

  constructor(private app: App) {}

  /** Whether the thumbnail of the file can stay for now. A GIF must play, and an
   * SVG is drawn in other colors than its thumbnail in the dark theme. */
  canWait = (fileId: FileId) => {
    const file = this.app.files[fileId];
    return (
      !!file &&
      !!this.getThumbnail(fileId) &&
      file.mimeType !== MIME_TYPES.gif &&
      file.mimeType !== MIME_TYPES.svg
    );
  };

  private getThumbnail(fileId: FileId) {
    const entry = this.app.imageCache.get(fileId);
    return entry?.isPlaceholder && !(entry.image instanceof Promise)
      ? entry.image
      : null;
  }

  /** Call it when the view or an element may have changed. */
  schedule = () => {
    const { ownerWindow } = this.app;
    // the timer of a window that closed never fires
    if (this.timer?.window === ownerWindow) {
      return;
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
  };

  loadNeeded = () => {
    const { state, scene, ownerWindow } = this.app;
    const { width, height, offsetLeft, offsetTop, zoom } = state;
    const elementsMap = scene.getNonDeletedElementsMap();
    // with half a view more on each side
    const bounds = viewportBoxToSceneBounds(
      {
        left: offsetLeft - width / 2,
        top: offsetTop - height / 2,
        right: offsetLeft + width * 1.5,
        bottom: offsetTop + height * 1.5,
      },
      state,
    );
    const fileIds = new Set<FileId>();
    for (const element of getInitializedImageElements(
      scene.getNonDeletedElements(),
    )) {
      const { fileId } = element;
      const thumbnail = this.getThumbnail(fileId);
      if (!thumbnail || !this.canWait(fileId) || this.loading.has(fileId)) {
        continue;
      }
      const target = getImageTargetSize(
        element,
        zoom.value * ownerWindow.devicePixelRatio,
      );
      if (
        // a new crop takes the size of the image
        element.id === state.croppingElementId ||
        (Math.max(target.width, target.height) >
          Math.max(thumbnail.naturalWidth, thumbnail.naturalHeight) &&
          isElementInViewBounds(element, bounds, elementsMap))
      ) {
        fileIds.add(fileId);
      }
    }
    if (fileIds.size) {
      this.load(fileIds);
    }
  };

  private load = async (fileIds: ReadonlySet<FileId>) => {
    const { app } = this;
    const show = (fileId: FileId) => {
      this.loading.delete(fileId);
      if (app.spoilers.isFileHidden(fileId)) {
        app.spoilers.endCrossFade(fileId);
      }
      for (const element of app.scene.getNonDeletedElements()) {
        if (element.type === "image" && element.fileId === fileId) {
          ShapeCache.delete(element);
        }
      }
      // only a repaint: a scene update for each photo makes a pan stutter
      app.imagePlaceholderUpdateEmitter.trigger();
    };
    fileIds.forEach((fileId) => this.loading.add(fileId));
    await updateImageCache({
      fileIds: [...fileIds],
      files: app.files,
      imageCache: app.imageCache,
      createImage: () => app.renderEnvironment.createImage(),
      rereadFile: app.props.rereadFile,
      onImageCacheUpdate: show,
    });
    // a file that failed shows the error placeholder
    fileIds.forEach((fileId) => this.loading.has(fileId) && show(fileId));
  };
}
