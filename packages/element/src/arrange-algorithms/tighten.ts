import {
  addGap,
  closeGaps,
  getCenterDistance,
  getClosedLayout,
  keepCenter,
  pickLayout,
  slideTogether,
  SIDE_BY_SIDE_BIASES,
  type LayoutOptions,
  type LayoutPosition,
  type LayoutRect,
} from "./layout";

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

  const candidates = SIDE_BY_SIDE_BIASES.map((bias) => {
    const isSideBySide = (a: number, b: number) =>
      getCenterDistance(before[a], before[b], "x") * bias >=
      getCenterDistance(before[a], before[b], "y");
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
    pickLayout(before, getClosedLayout(before), candidates, aspectRatio),
  );
};
