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
/** ms: a shorter look says nothing */
const MIN_TIME = 80;
/** ms: the page was hidden */
const HIDDEN_FRAME = 1000;

/**
 * MyOC: how many images are decoded at the same time.
 *
 * No browser tells how fast a device is, and Safari does not tell its memory
 * either. So a device starts with a low number, and the zooms of the user change
 * it: one more after a zoom that stayed smooth while images were decoded, and one
 * less, for good, after a jerky one.
 */
export class ImageWorkerLimit {
  readonly maxBytes: number;
  private readonly start: number;
  private workers: number;
  private max: number;

  constructor({ start, max, maxBytes } = getDeviceLimits()) {
    this.start = this.workers = start;
    this.max = max;
    this.maxBytes = maxBytes;
  }

  get() {
    return this.workers;
  }

  onZoom({ isSmooth }: { isSmooth: boolean }) {
    if (isSmooth) {
      this.workers = Math.min(this.workers + 1, this.max);
    } else {
      this.workers = Math.max(this.workers - 1, MIN_WORKERS);
      this.max = this.workers;
    }
  }

  /** A job that fails can mean that no memory is left. */
  onFailedJob() {
    this.workers = this.max = Math.min(this.workers, this.start);
  }
}

/** Shared by all editors, and kept until the page closes: a new editor, for
 * another canvas, does not start again. Never stored. */
export const imageWorkerLimit = new ImageWorkerLimit();

/**
 * Looks at the frames until `isDecoding` is false, or until the first jerky one.
 * Returns a function that stops it with no result.
 */
export const watchFrames = (
  window: Window,
  isDecoding: () => boolean,
  onEnd: (result: { isSmooth: boolean } | null) => void,
) => {
  let start: number | null = null;
  let last = 0;
  const onFrame = (now: number) => {
    if (start === null) {
      start = now;
    } else if (now - last > JERKY_FRAME) {
      onEnd(now - last > HIDDEN_FRAME ? null : { isSmooth: false });
      return;
    }
    last = now;
    if (isDecoding()) {
      handle = window.requestAnimationFrame(onFrame);
    } else {
      onEnd(now - start >= MIN_TIME ? { isSmooth: true } : null);
    }
  };
  let handle = window.requestAnimationFrame(onFrame);
  return () => window.cancelAnimationFrame(handle);
};
