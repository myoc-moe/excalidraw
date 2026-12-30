import type { Box } from "./rasterTextures";

type View = { bounds: Box; px: number; time: number };

/** ms that it looks ahead: about the time to load an image */
const AHEAD = 350;
/** A step that comes later than this starts a new move. */
const MAX_STEP = 120;
const MAX_ZOOM_AHEAD = 4;
/** views. A small screen moves over more of them in the same time. */
const MAX_PAN_AHEAD = 2.5;

const getWidth = ([x1, , x2]: Box) => x2 - x1;

/** Guesses from the last steps of a pan or a zoom what the view shows soon. */
export class ViewMotion {
  private last: View | null = null;
  /** doublings of the zoom for each ms */
  private zoomSpeed = 0;
  /** scene units for each ms */
  private speed = { x: 0, y: 0 };
  /** the point that stays where it is in a zoom */
  private focus: { x: number; y: number } | null = null;

  update(bounds: Box, px: number, time: number) {
    const { last } = this;
    if (
      last &&
      last.px === px &&
      last.bounds.every((v, i) => v === bounds[i])
    ) {
      return;
    }
    this.last = { bounds, px, time };
    const duration = last ? time - last.time : Infinity;
    if (!last || duration > MAX_STEP) {
      this.stop();
      return;
    }
    const smooth = (old: number, value: number) => old * 0.6 + value * 0.4;
    const step = Math.max(duration, 4);
    this.zoomSpeed = smooth(this.zoomSpeed, Math.log2(px / last.px) / step);
    const width = getWidth(bounds);
    const lastWidth = getWidth(last.bounds);
    if (Math.abs(width / lastWidth - 1) > 1e-3) {
      const getFixed = (axis: 0 | 1) =>
        (last.bounds[axis] * width - bounds[axis] * lastWidth) /
        (width - lastWidth);
      this.focus = { x: getFixed(0), y: getFixed(1) };
      this.speed = { x: 0, y: 0 };
    } else {
      this.focus = null;
      this.speed = {
        x: smooth(this.speed.x, (bounds[0] - last.bounds[0]) / step),
        y: smooth(this.speed.y, (bounds[1] - last.bounds[1]) / step),
      };
    }
  }

  stop() {
    this.zoomSpeed = 0;
    this.speed = { x: 0, y: 0 };
    this.focus = null;
  }

  /** What the view shows soon, and at how many px for each scene unit. `steps`:
   * where it is on the way. A pan across the corners leaves the most of `bounds`
   * out. */
  getAhead(): { bounds: Box; px: number; steps: Box[] } | null {
    const { last, focus, speed } = this;
    if (!last) {
      return null;
    }
    const { bounds, px } = last;
    const [x1, y1, x2, y2] = bounds;
    if (focus) {
      const factor = Math.min(
        MAX_ZOOM_AHEAD,
        Math.max(1 / MAX_ZOOM_AHEAD, 2 ** (this.zoomSpeed * AHEAD)),
      );
      const { x, y } = focus;
      const ahead: Box = [
        x + (x1 - x) / factor,
        y + (y1 - y) / factor,
        x + (x2 - x) / factor,
        y + (y2 - y) / factor,
      ];
      return { bounds: ahead, px: px * factor, steps: [ahead] };
    }
    if (!speed.x && !speed.y) {
      return null;
    }
    const limit = (value: number, size: number) =>
      Math.min(
        size * MAX_PAN_AHEAD,
        Math.max(-size * MAX_PAN_AHEAD, value * AHEAD * 2),
      );
    const x = limit(speed.x, x2 - x1);
    const y = limit(speed.y, y2 - y1);
    // half a view apart
    const count =
      Math.ceil(
        Math.max(Math.abs(x) / (x2 - x1), Math.abs(y) / (y2 - y1)) * 2,
      ) + 1;
    // all that is on the way
    return {
      bounds: [
        Math.min(x1, x1 + x),
        Math.min(y1, y1 + y),
        Math.max(x2, x2 + x),
        Math.max(y2, y2 + y),
      ],
      px,
      steps: Array.from({ length: count }, (_, index) => {
        const part = index / Math.max(1, count - 1);
        return [
          x1 + x * part,
          y1 + y * part,
          x2 + x * part,
          y2 + y * part,
        ] as const;
      }),
    };
  }

  getFocus() {
    return this.focus;
  }
}
