/**
 * Closes the space between boxes without a change in how they sit relative to
 * each other. `settleGroups` places its groups with it.
 */

import {
  MOVE_TOLERANCE,
  getRectBounds,
  isSameLayout,
  overlapsOnX,
  overlapsOnY,
  type Axis,
  type LayoutRect,
} from "./layout";

const MAX_PASSES = 20;

const getSize = (rect: LayoutRect, axis: Axis) =>
  axis === "x" ? rect.w : rect.h;

const getCenter = (rect: LayoutRect, axis: Axis) =>
  rect[axis] + getSize(rect, axis) / 2;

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
 * Moves the boxes together until they touch. For each pair, the centers keep
 * their order on both axes. A pair that was apart on one axis only, such as two
 * boxes side by side, stays apart on that axis.
 *
 * `before` has the boxes at their old size, without an overlap. In `boxes` they
 * can have another size, and overlap. `sideBySideBias` above 1 puts more of the
 * diagonal pairs side by side, and below 1 it stacks more of them. With null the
 * boxes close in from where they are, which needs boxes without an overlap.
 */
export const closeGapsInOrder = (
  before: readonly LayoutRect[],
  boxes: readonly LayoutRect[],
  sideBySideBias: number | null,
): LayoutRect[] => {
  const isApartOnX = (a: number, b: number) =>
    !overlapsOnX(before[a], before[b]);
  const isApartOnY = (a: number, b: number) =>
    !overlapsOnY(before[a], before[b]);

  // Taken once: lines that meet on the way must not swap or join.
  const linesX = getLines(boxes, "x");
  const linesY = getLines(boxes, "y");

  const closeOnce = (
    rects: readonly LayoutRect[],
    separatesOnX: (a: number, b: number) => boolean,
    separatesOnY: (rects: LayoutRect[], a: number, b: number) => boolean,
  ) => {
    const closedOnX = shorten(
      rects,
      "x",
      linesX,
      (a, b) => !isApartOnY(a, b) || separatesOnX(a, b),
    );
    return shorten(
      closedOnX,
      "y",
      linesY,
      (a, b) => !isApartOnX(a, b) || separatesOnY(closedOnX, a, b),
    );
  };

  let result = [...boxes];
  if (sideBySideBias !== null) {
    /** The distance between two centers, where 1 is touching. */
    const getDistance = (a: number, b: number, axis: Axis) =>
      Math.abs(getCenter(boxes[a], axis) - getCenter(boxes[b], axis)) /
      ((getSize(boxes[a], axis) + getSize(boxes[b], axis)) / 2);
    const isSideBySide = (a: number, b: number) =>
      isApartOnX(a, b) &&
      getDistance(a, b, "x") * sideBySideBias >= getDistance(a, b, "y");
    result = closeOnce(
      result,
      isSideBySide,
      (_, a, b) => isApartOnY(a, b) && !isSideBySide(a, b),
    );
  }
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const current = result;
    result = closeOnce(
      current,
      (a, b) => overlapsOnY(current[a], current[b]),
      (closedOnX, a, b) => overlapsOnX(closedOnX[a], closedOnX[b]),
    );
    if (isSameLayout(current, result)) {
      break;
    }
  }
  return result;
};
