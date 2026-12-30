import { isAndroid, isIOS } from "@excalidraw/common";

/** ms in which a second loss means that the device cannot do it */
const SECOND_LOSS = 2 * 60_000;
/** ms after a loss in which no large picture loads */
const CALM = 3_000;
/** ms after a page comes back to the front. A loss then says nothing about the
 * memory that we take: a browser takes the context of a page in the background. */
const RETURN = 2_000;
/** ms in which the losses of several editors are one */
const SAME_LOSS = 1_000;
/** of the limits, at the least */
const MIN_SHARE = 1 / 4;

/**
 * What to do when a phone or an iPad takes the context away, which it does when it
 * has too little memory. The limits for its pictures (`share`) are half as high from
 * then on, until the page closes, and the pictures come back slowly. With the same
 * limits and everything at once, the next loss follows, and then Safari ends the
 * page: that happened on an iPad with 331 images, 27 s and 29 s after the first
 * loss.
 */
export class LossGuard {
  /** of the limits for the textures of images and GIFs, the atlas, and the frames of
   * GIFs. Some of them have a least size. */
  share = 1;
  private lastLoss = -Infinity;
  private shownAt = -Infinity;
  private calmUntil = -Infinity;
  private last = { time: -Infinity, mustStop: false };
  private isWaiting = false;

  constructor(private readonly isSmallDevice = isIOS || isAndroid) {}

  onShown(now: number) {
    this.shownAt = now;
  }

  /** Returns whether to stop: Canvas 2D is better than a page that ends. */
  onLost(now: number, isHidden: boolean) {
    if (!this.isSmallDevice) {
      return false;
    }
    this.isWaiting = true;
    if (now - this.last.time < SAME_LOSS) {
      return this.last.mustStop;
    }
    if (isHidden || now - this.shownAt < RETURN) {
      return false;
    }
    const isSecond = now - this.lastLoss < SECOND_LOSS;
    this.share = Math.max(MIN_SHARE, this.share / 2);
    // a user who turns it on again gets a new try, with the lower limits
    this.lastLoss = isSecond ? -Infinity : now;
    this.last = { time: now, mustStop: isSecond };
    return isSecond;
  }

  onRestored(now: number) {
    if (this.isWaiting) {
      this.isWaiting = false;
      this.calmUntil = now + CALM;
    }
  }

  /** ms until large pictures may load again */
  getCalm(now: number) {
    return Math.max(0, this.calmUntil - now);
  }
}

/** of the page: all its editors share the memory of the device */
export const lossGuard = new LossGuard();
