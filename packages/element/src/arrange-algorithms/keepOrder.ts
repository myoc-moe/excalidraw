/**
 * Closes the space between boxes without a change in how they sit relative to
 * each other. `settleGroups` places its groups with it.
 */

import {
  MOVE_TOLERANCE,
  getRectBounds,
  getSize,
  getCenter,
  getCenterDistance,
  overlapsOnX,
  overlapsOnY,
  type Axis,
  type LayoutRect,
} from "./layout";

/**
 * The indices of the boxes in lines, by their center on the axis. Boxes in one
 * line have the same center.
 */
const getLines = (boxes: readonly LayoutRect[], axis: Axis): number[][] => {
  const lines: number[][] = [];
  let lastCenter = -Infinity;
  for (const { index, center } of boxes
    .map((box, index) => ({ index, center: getCenter(box, axis) }))
    .sort((a, b) => a.center - b.center)) {
    if (center - lastCenter < MOVE_TOLERANCE) {
      lines[lines.length - 1].push(index);
    } else {
      lines.push([index]);
    }
    lastCenter = center;
  }
  return lines;
};

/**
 * Makes the layout as short as possible on one axis. The lines keep their order,
 * and each pair for which `mustSeparate` is true ends up without an overlap on
 * the axis. A line with room to move stays at its old share of the length.
 */
const shorten = (
  boxes: readonly LayoutRect[],
  axis: Axis,
  lines: readonly number[][],
  mustSeparate: (a: number, b: number) => boolean,
): LayoutRect[] => {
  const getHalf = (index: number) => getSize(boxes[index], axis) / 2;
  const halves = lines.map((line) => Math.max(...line.map(getHalf)));

  /** How far the center of a line must be after the center of an earlier one. */
  const distances = lines.map((line, lineIndex) =>
    lines.slice(0, lineIndex).map((earlier) => {
      let distance = 0;
      for (const a of earlier) {
        for (const b of line) {
          if (mustSeparate(a, b)) {
            distance = Math.max(distance, getHalf(a) + getHalf(b));
          }
        }
      }
      return distance;
    }),
  );

  // the range in which each center can be while the layout stays at its shortest
  const lowest = [...halves];
  for (let line = 0; line < lines.length; line++) {
    for (let earlier = 0; earlier < line; earlier++) {
      lowest[line] = Math.max(
        lowest[line],
        lowest[earlier] + distances[line][earlier],
      );
    }
  }
  const length = Math.max(...lowest.map((low, line) => low + halves[line]));
  const highest = halves.map((half) => length - half);
  for (let line = lines.length - 1; line >= 0; line--) {
    for (let earlier = 0; earlier < line; earlier++) {
      highest[earlier] = Math.min(
        highest[earlier],
        highest[line] - distances[line][earlier],
      );
    }
  }

  const bounds = getRectBounds(boxes);
  const oldLength = getSize(bounds, axis);
  const centers: number[] = [];
  const result = [...boxes];
  lines.forEach((line, lineIndex) => {
    const half = halves[lineIndex];
    const room = oldLength - 2 * half;
    const share =
      room > 0
        ? (getCenter(boxes[line[0]], axis) - bounds[axis] - half) / room
        : 0;
    let center = Math.max(
      lowest[lineIndex],
      half + share * (length - 2 * half),
    );
    centers.forEach((earlierCenter, earlier) => {
      center = Math.max(center, earlierCenter + distances[lineIndex][earlier]);
    });
    center = Math.min(center, highest[lineIndex]);
    centers.push(center);
    for (const index of line) {
      result[index] = { ...boxes[index], [axis]: center - getHalf(index) };
    }
  });
  return result;
};

/**
 * Moves the boxes together, and makes the layout short on both axes. For each
 * pair, the centers keep their order on both axes. A pair that was apart on one
 * axis only, such as two boxes side by side, stays apart on that axis.
 *
 * A box with room to move stays at its old share of the length, so it does not
 * always touch another box.
 *
 * `before` has the boxes at their old size, without an overlap. In `boxes` they
 * can have another size, and overlap. `sideBySideBias` above 1 puts more of the
 * diagonal pairs side by side, and below 1 it stacks more of them.
 */
export const closeGapsInOrder = (
  before: readonly LayoutRect[],
  boxes: readonly LayoutRect[],
  sideBySideBias: number,
): LayoutRect[] => {
  // Taken once: lines that meet on the way must not swap or join.
  const linesX = getLines(boxes, "x");
  const linesY = getLines(boxes, "y");

  const wasOnlySideBySide = (a: number, b: number) =>
    overlapsOnY(before[a], before[b]);
  const wasOnlyStacked = (a: number, b: number) =>
    overlapsOnX(before[a], before[b]);
  const isSideBySide = (a: number, b: number) =>
    wasOnlySideBySide(a, b) ||
    (!wasOnlyStacked(a, b) &&
      getCenterDistance(boxes[a], boxes[b], "x") * sideBySideBias >=
        getCenterDistance(boxes[a], boxes[b], "y"));

  const apart = shorten(
    shorten(boxes, "x", linesX, isSideBySide),
    "y",
    linesY,
    (a, b) => !isSideBySide(a, b),
  );
  // Now a diagonal pair can move on one axis if it is apart on the other.
  const closedOnX = shorten(
    apart,
    "x",
    linesX,
    (a, b) => wasOnlySideBySide(a, b) || overlapsOnY(apart[a], apart[b]),
  );
  return shorten(
    closedOnX,
    "y",
    linesY,
    (a, b) => wasOnlyStacked(a, b) || overlapsOnX(closedOnX[a], closedOnX[b]),
  );
};
