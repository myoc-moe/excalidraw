import { isAndroid, isIOS } from "@excalidraw/common";

const MB = 1024 * 1024;
const MIN_WORKERS = 2;

/** `maxBytes` is for all images that are decoded at the same time: each takes its
 * full size for a moment, 48 MB for a photo of 12 megapixels. */
const getDeviceLimits = () =>
  isAndroid || isIOS
    ? { start: MIN_WORKERS, max: 4, maxBytes: 240 * MB }
    : { start: 3, max: 8, maxBytes: 512 * MB };

/** ms from one frame to the next, above which a zoom feels jerky: more than two
 * frames of a 60 Hz screen */
const JERKY_FRAME = 35;
/** ms of smooth zoom before one more. The jobs that run end soon after a zoom
 * starts, so on a fast device it takes a few zooms. */
const SMOOTH_TIME = 80;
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
  readonly maxBytes: number;
  private readonly start: number;
  private workers: number;
  private max: number;
  private smoothTime = 0;

  constructor({ start, max, maxBytes } = getDeviceLimits()) {
    this.start = this.workers = start;
    this.max = max;
    this.maxBytes = maxBytes;
  }

  get() {
    return this.workers;
  }

  /** a frame of a zoom while images were decoded, `isLast` when that is done.
   * Returns whether the number changed. */
  addFrame(duration: number, { isLast }: { isLast: boolean }) {
    if (duration > HIDDEN_FRAME) {
      return false;
    }
    if (duration > JERKY_FRAME) {
      this.setMax(Math.max(this.workers - 1, MIN_WORKERS));
      return true;
    }
    this.smoothTime += duration;
    if (!isLast || this.smoothTime < SMOOTH_TIME || this.workers === this.max) {
      return false;
    }
    this.workers++;
    this.smoothTime = 0;
    return true;
  }

  /** A job that fails can mean that no memory is left. */
  onFailedJob() {
    this.setMax(Math.min(this.workers, this.start));
  }

  private setMax(max: number) {
    this.workers = this.max = max;
    this.smoothTime = 0;
  }
}

/** Shared by all editors, and kept until the page closes: a new editor, for
 * another canvas, does not start again. Never stored. */
export const imageWorkerLimit = new ImageWorkerLimit();

/** Calls `onFrame` with the time from each frame to the next, until it returns
 * false. Returns a function that stops it. */
export const watchFrames = (
  window: Window,
  onFrame: (duration: number) => boolean,
) => {
  let last: number | null = null;
  const run = (now: number) => {
    if (last === null || onFrame(now - last)) {
      last = now;
      handle = window.requestAnimationFrame(run);
    }
  };
  let handle = window.requestAnimationFrame(run);
  return () => window.cancelAnimationFrame(handle);
};
