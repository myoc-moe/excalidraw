/**
 * The time that one frame has for everything besides the draw: uploads of images,
 * pictures of shapes and text. All of it shares one budget, so that no frame does
 * a bit too much of each.
 */
export class FrameBudget {
  private start = 0;
  private limit = 0;
  private steps = 0;
  /** how long the graphics chip takes for an upload, learned on the way */
  msPerMB = 2;

  begin(limit: number) {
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

  isOver() {
    return performance.now() - this.start > this.limit;
  }

  addUpload(megabytes: number, ms: number) {
    this.msPerMB = this.msPerMB * 0.9 + (ms / megabytes) * 0.1;
  }
}
