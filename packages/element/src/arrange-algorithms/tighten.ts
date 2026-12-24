import {
  addGap,
  closeGaps,
  getClosedLayout,
  keepCenter,
  pickLayout,
  slideTogether,
  type LayoutOptions,
  type LayoutPosition,
  type LayoutRect,
} from "./layout";

/**
 * How much more a pair counts as side by side than as stacked. Above 1 the
 * result gets wider, below 1 it gets taller.
 */
const SIDE_BY_SIDE_BIASES = Array.from(
  { length: 13 },
  (_, index) => 2 ** ((index - 6) / 1.5),
);

/**
 * Slides the rects together and tries to keep each pair on the sides they are
 * on now.
 */
export const tighten = (
  rects: readonly LayoutRect[],
  { gap, aspectRatio }: LayoutOptions,
): LayoutPosition[] => {
  if (rects.length < 2) {
    return rects.map(({ x, y }) => ({ x, y }));
  }
  const before = addGap(rects, gap);

  /** The distance between two centers, where 1 is touching. */
  const distanceX = (a: LayoutRect, b: LayoutRect) =>
    Math.abs(a.x + a.w / 2 - b.x - b.w / 2) / ((a.w + b.w) / 2);
  const distanceY = (a: LayoutRect, b: LayoutRect) =>
    Math.abs(a.y + a.h / 2 - b.y - b.h / 2) / ((a.h + b.h) / 2);

  const candidates = SIDE_BY_SIDE_BIASES.map((bias) => {
    const isSideBySide = (a: number, b: number) =>
      distanceX(before[a], before[b]) * bias >= distanceY(before[a], before[b]);
    return closeGaps(
      slideTogether(
        slideTogether(before, "x", isSideBySide),
        "y",
        (a, b) => !isSideBySide(a, b),
      ),
    );
  });
  return keepCenter(
    rects,
    pickLayout(
      before,
      getClosedLayout(before, aspectRatio),
      candidates,
      aspectRatio,
    ),
  );
};
