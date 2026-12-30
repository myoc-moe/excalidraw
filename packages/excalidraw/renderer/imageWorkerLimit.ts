import { isAndroid, isIOS } from "@excalidraw/common";

const MB = 1024 * 1024;
/** one photo of 12 megapixels */
const MIN_BYTES = 48 * MB;

/** The number never goes below `start`. `maxBytes` is for all images that are
 * decoded at the same time: each takes its full size for a moment, 48 MB for a
 * photo of 12 megapixels. */
const getDeviceLimits = () =>
  isAndroid || isIOS
    ? // two large PNGs at the same time ended a page on an iPad
      { start: 2, max: 4, maxBytes: (isIOS ? 160 : 240) * MB }
    : { start: 3, max: 8, maxBytes: 768 * MB };

/** ms from one frame to the next, above which a zoom feels jerky: more than two
 * frames of a 60 Hz screen */
const JERKY_FRAME = 35;
/** ms of smooth zoom before one more. The jobs that run end soon after a zoom
 * starts, so on a fast device it takes a few zooms. */
const SMOOTH_TIME = 80;
/** ms from one step down to the next: a wheel makes many short zooms */
const DECREASE_INTERVAL = 1000;
/** ms: the page was hidden */
const HIDDEN_FRAME = 1000;

/**
 * MyOC: how many images are decoded at the same time.
 *
 * No browser tells how fast a device is, and Safari does not tell its memory
 * either. So a device starts with a low number, and the zooms of the user change
 * it: one more after zooms that stayed smooth while images were decoded, and one
 * less, for good, after a jerky one.
 */
export class ImageWorkerLimit {
  maxBytes: number;
  private start: number;
  private workers: number;
  private max: number;
  private smoothTime = 0;
  private lastDecrease = -Infinity;

  constructor({ start, max, maxBytes } = getDeviceLimits()) {
    this.start = this.workers = start;
    this.max = max;
    this.maxBytes = maxBytes;
  }

  get() {
    return this.workers;
  }

  /** a frame of a zoom while images were decoded, `isLast` when that is done */
  addFrame({
    now,
    duration,
    isLast,
  }: {
    now: number;
    duration: number;
    isLast: boolean;
  }) {
    if (duration > HIDDEN_FRAME) {
      return;
    }
    if (duration > JERKY_FRAME) {
      // the clock of another window can be behind
      if (Math.abs(now - this.lastDecrease) >= DECREASE_INTERVAL) {
        this.workers = this.max = Math.max(this.workers - 1, this.start);
        this.lastDecrease = now;
      }
      return;
    }
    this.smoothTime += duration;
    if (isLast && this.smoothTime >= SMOOTH_TIME && this.workers < this.max) {
      this.workers++;
      this.smoothTime = 0;
    }
  }

  /** A job that fails can mean that no memory is left. */
  onFailedJob() {
    this.workers = this.max = this.start;
  }

  /** The browser has emptied the pictures of the canvas: one image at a time from
   * now on. */
  onLostPictures() {
    this.workers = this.max = this.start = 1;
    this.maxBytes = Math.max(MIN_BYTES, this.maxBytes / 2);
  }
}

/** Shared by all editors, and kept until the page closes: a new editor, for
 * another canvas, does not start again. Never stored. */
export const imageWorkerLimit = new ImageWorkerLimit();

/** Calls `onFrame` for each frame after the first, until it returns false.
 * Returns a function that stops it. */
export const watchFrames = (
  window: Window,
  onFrame: (frame: { now: number; duration: number }) => boolean,
) => {
  let last: number | null = null;
  const run = (now: number) => {
    if (last === null || onFrame({ now, duration: now - last })) {
      last = now;
      handle = window.requestAnimationFrame(run);
    }
  };
  let handle = window.requestAnimationFrame(run);
  return () => window.cancelAnimationFrame(handle);
};
