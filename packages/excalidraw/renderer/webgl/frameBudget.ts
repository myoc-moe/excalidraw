/**
 * The time that one frame has for everything besides the draw: uploads of images,
 * pictures of shapes and text. All of it shares one budget, so that no frame does
 * a bit too much of each.
 */
export class FrameBudget {
  private start = 0;
  private limit = 0;
  private steps = 0;
  /** MB that may still go to the graphics chip in this frame. The time of an
   * upload says little on a phone: the call returns, and the chip stalls later,
   * where no timer of the page sees it. */
  private megabytes = 0;
  /** how long the graphics chip takes for an upload, learned on the way */
  msPerMB = 2;

  begin(limit: number, megabytes: number) {
    this.megabytes = megabytes;
    this.start = performance.now();
    this.limit = limit;
    this.steps = 0;
  }

  /** Whether a step that takes about `ms` fits. The first one always does, or
   * a slow device would never get ahead. */
  has(ms: number) {
    if (this.steps > 0 && performance.now() - this.start + ms > this.limit) {
      return false;
    }
    this.steps++;
    return true;
  }

  /** MB that are left */
  getMegabytes() {
    return Math.max(0, this.megabytes);
  }

  /** Call it for each upload. */
  use(megabytes: number) {
    this.megabytes -= megabytes;
  }

  /** ms that are left */
  getRest() {
    return Math.max(0, this.limit - this.getTime());
  }

  /** ms since the frame started */
  getTime() {
    return performance.now() - this.start;
  }

  addUpload(megabytes: number, ms: number) {
    this.use(megabytes);
    // Some browsers have a clock of 1 ms, and small uploads say little. Never so
    // low that one frame takes on a whole large picture.
    const weight = Math.min(0.3, megabytes * 0.2);
    this.msPerMB = Math.max(
      0.4,
      this.msPerMB * (1 - weight) + (ms / megabytes) * weight,
    );
  }
}
