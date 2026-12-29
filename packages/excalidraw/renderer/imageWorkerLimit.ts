import { isAndroid, isIOS } from "@excalidraw/common";

/** A photo of 12 megapixels takes 48 MB while a worker decodes it. */
const PHONE_MIN_WORKERS = 2;
const PHONE_MAX_WORKERS = 4;
const COMPUTER_WORKERS = 3;

/** ms from one frame to the next, above which a zoom feels jerky: more than two
 * frames of a 60 Hz screen */
const JERKY_FRAME = 35;
/** with fewer frames, a zoom says nothing */
const MIN_FRAMES = 5;

/**
 * MyOC: how many images are decoded at the same time.
 *
 * No browser tells how fast a phone or a tablet is, and Safari does not tell its
 * memory either. So they start with the lowest number, and the zooms of the user
 * change it: one more after a zoom that stayed smooth while images were decoded,
 * and one less, for good, after a jerky one.
 */
export class ImageWorkerLimit {
  private workers = PHONE_MIN_WORKERS;
  private max = PHONE_MAX_WORKERS;

  isFixed() {
    return !isAndroid && !isIOS;
  }

  get() {
    return this.isFixed() ? COMPUTER_WORKERS : this.workers;
  }

  onZoom({ isSmooth }: { isSmooth: boolean }) {
    if (isSmooth) {
      this.workers = Math.min(this.workers + 1, this.max);
    } else {
      this.workers = Math.max(this.workers - 1, PHONE_MIN_WORKERS);
      this.max = this.workers;
    }
  }

  /** A job that fails can mean that no memory is left. */
  onFailedJob() {
    this.workers = this.max = PHONE_MIN_WORKERS;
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
  let last: number | null = null;
  let frames = 0;
  const onFrame = () => {
    const now = performance.now();
    if (last !== null) {
      frames++;
      if (now - last > JERKY_FRAME) {
        onEnd({ isSmooth: false });
        return;
      }
    }
    last = now;
    if (isDecoding()) {
      handle = window.requestAnimationFrame(onFrame);
    } else {
      onEnd(frames >= MIN_FRAMES ? { isSmooth: true } : null);
    }
  };
  let handle = window.requestAnimationFrame(onFrame);
  return () => window.cancelAnimationFrame(handle);
};
