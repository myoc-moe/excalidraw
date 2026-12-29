import {
  clearThumbHashPlaceholders,
  elementWithCanvasCache,
  freeCanvas,
} from "@excalidraw/element";

import { imageWorkerLimit } from "./imageWorkerLimit";
import { clearLinkIcons } from "./staticScene";

/** px of the picture that is only there to be looked at. A browser can keep a
 * small one in another kind of memory. */
const MARKER_SIZE = 256;
/** px of the copy of each picture that is looked at */
const SAMPLE_SIZE = 4;
/** pictures to look at in one go */
export const MAX_SAMPLES = 64;
/** ms that the sharp pictures wait after a loss that follows another one. Twice as
 * long each time, up to `MAX_SHARP_DELAY`: when the browser empties the new
 * pictures too, more large ones do not help. */
const SHARP_DELAY = 2_000;
const MAX_SHARP_DELAY = 15_000;
/** ms from one repair to the next while the new pictures are empty at the next
 * look. Twice as long each time, up to `MAX_REPAIR_DELAY`. */
const REPAIR_DELAY = 500;
const MAX_REPAIR_DELAY = 5_000;
/** ms without a loss until all is as it was before the first one */
const CALM_TIME = 60_000;

/** Whether each of the samples, next to each other in one row, is transparent. */
export const getEmptySamples = (data: Uint8ClampedArray, count: number) =>
  Array.from({ length: count }, (_, index) => {
    for (let y = 0; y < SAMPLE_SIZE; y++) {
      for (let x = 0; x < SAMPLE_SIZE; x++) {
        if (data[((y * count + index) * SAMPLE_SIZE + x) * 4 + 3]) {
          return false;
        }
      }
    }
    return true;
  });

/** Draws all pictures small next to each other and reads them once: a read waits
 * for the graphics chip, so it must not be one for each picture. */
const areEmpty = (
  pictures: readonly HTMLCanvasElement[],
  document: Document,
) => {
  const canvas = document.createElement("canvas");
  canvas.width = pictures.length * SAMPLE_SIZE;
  canvas.height = SAMPLE_SIZE;
  const context = canvas.getContext("2d")!;
  // else thin lines can be missed
  context.imageSmoothingQuality = "high";
  pictures.forEach((picture, index) => {
    if (picture.width && picture.height) {
      context.drawImage(
        picture,
        index * SAMPLE_SIZE,
        0,
        SAMPLE_SIZE,
        SAMPLE_SIZE,
      );
    }
  });
  const { data } = context.getImageData(0, 0, canvas.width, SAMPLE_SIZE);
  freeCanvas(canvas);
  return getEmptySamples(data, pictures.length);
};

/**
 * MyOC: finds out whether the browser has emptied the pictures of the page.
 *
 * WebKit draws in a process of its own. When that process ends, for lack of
 * memory or while the page is in the background, each canvas and each
 * `ImageBitmap` is transparent, with no error and no event. One picture that
 * nothing else uses shows it. All editors share it, because they share the cache
 * and the limits too.
 */
export class PictureLoss {
  private marker: HTMLCanvasElement | null = null;
  /** draw everything again, the sharp pictures after `delay` ms */
  private editors = new Set<(delay: number) => void>();
  private lastLoss = -Infinity;
  private sharpDelay = 0;
  private repairDelay = 0;
  private nextRepair = -Infinity;

  /** Returns the function to call when the editor closes. */
  addEditor(drawAgain: (delay: number) => void, document: Document) {
    if (!this.editors.size) {
      // nobody has looked at the last one since
      this.mark(document);
    }
    this.editors.add(drawAgain);
    return () => {
      this.editors.delete(drawAgain);
      if (!this.editors.size) {
        this.unmark();
      }
    };
  }

  /** whether another loss is likely */
  isRecent() {
    return performance.now() - this.lastLoss < CALM_TIME;
  }

  private unmark() {
    if (this.marker) {
      freeCanvas(this.marker);
      this.marker = null;
    }
  }

  private mark(document: Document) {
    this.unmark();
    try {
      const marker = document.createElement("canvas");
      marker.width = marker.height = MARKER_SIZE;
      marker.getContext("2d")!.fillRect(0, 0, MARKER_SIZE, MARKER_SIZE);
      this.marker = marker;
    } catch {
      // no memory is left for a canvas: the next check makes it
    }
  }

  /**
   * Looks at the marker and at `pictures`. Repairs a loss of all pictures at
   * once: each editor draws again. Returns null when it could not look.
   */
  check(
    pictures: readonly HTMLCanvasElement[],
    document: Document,
    /** the page comes back: the reason of a loss is not a lack of memory then */
    isReturn: boolean,
  ): {
    isAll: boolean;
    /** whether it is not one of several losses that follow each other */
    isFirst: boolean;
    /** which of `pictures` are empty */
    empty: readonly boolean[];
  } | null {
    if (!this.marker) {
      this.mark(document);
      return null;
    }
    let isAll: boolean;
    let empty: boolean[];
    try {
      [isAll, ...empty] = areEmpty([this.marker, ...pictures], document);
    } catch {
      // no memory is left for a canvas, and a draw reports that
      return null;
    }
    const isFirst = isAll && !this.isRecent();
    const now = performance.now();
    if (!isAll) {
      this.repairDelay = 0;
    } else if (now >= this.nextRepair || isReturn) {
      this.repairDelay = Math.min(
        Math.max(REPAIR_DELAY, 2 * this.repairDelay),
        MAX_REPAIR_DELAY,
      );
      this.nextRepair = now + this.repairDelay;
      this.repair(document, isReturn);
    }
    return { isAll, isFirst, empty };
  }

  private repair(document: Document, isReturn: boolean) {
    elementWithCanvasCache.clear();
    clearThumbHashPlaceholders();
    clearLinkIcons();
    if (!isReturn) {
      this.sharpDelay = this.isRecent()
        ? Math.min(Math.max(SHARP_DELAY, 2 * this.sharpDelay), MAX_SHARP_DELAY)
        : 0;
      this.lastLoss = performance.now();
      elementWithCanvasCache.lowerLimit();
      imageWorkerLimit.onLostPictures();
    }
    this.mark(document);
    const delay = isReturn ? 0 : this.sharpDelay;
    this.editors.forEach((drawAgain) => drawAgain(delay));
  }
}

export const pictureLoss = new PictureLoss();
