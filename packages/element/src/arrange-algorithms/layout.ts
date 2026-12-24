/**
 * Shared parts of the arrange algorithms that keep the current layout
 * (`settle.ts`, `tighten.ts`).
 */

export type LayoutRect = { x: number; y: number; w: number; h: number };

export type LayoutPosition = { x: number; y: number };

export type LayoutOptions = {
  gap: number;
  /** width / height that the result should lean to, or null for no bias */
  aspectRatio: number | null;
};

type Axis = "x" | "y";

/** Rounding errors below this do not count as an overlap. */
export const EPSILON = 1e-6;

/** Rects this close count as touching. Below what a user can see. */
const TOUCH_TOLERANCE = 0.01;

const SHAPE_WEIGHT = 1.2;

/** The current layout stays, unless a new one is better by this much. */
const KEEP_AS_IS_MARGIN = 0.03;

const CLOSE_GAPS_PASSES = 6;

export const getRectBounds = (rects: readonly LayoutRect[]) => {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const rect of rects) {
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.w);
    maxY = Math.max(maxY, rect.y + rect.h);
  }
  return {
    x: minX,
    y: minY,
    w: maxX - minX,
    h: maxY - minY,
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2,
  };
};

export const getTotalArea = (rects: readonly LayoutRect[]) =>
  rects.reduce((area, rect) => area + rect.w * rect.h, 0);

/**
 * Adds the gap to the size of each rect, so that rects which touch are one gap
 * apart. A line has no height or width: it gets at least 1, so areas are never 0.
 */
export const addGap = (
  rects: readonly LayoutRect[],
  gap: number,
): LayoutRect[] =>
  rects.map((rect) => ({
    x: rect.x,
    y: rect.y,
    w: Math.max(rect.w + gap, 1),
    h: Math.max(rect.h + gap, 1),
  }));

/** Moves the layout so that its middle is where the middle was before. */
export const keepCenter = (
  before: readonly LayoutRect[],
  after: readonly LayoutPosition[],
): LayoutPosition[] => {
  const beforeBounds = getRectBounds(before);
  const afterBounds = getRectBounds(
    after.map(({ x, y }, index) => ({
      x,
      y,
      w: before[index].w,
      h: before[index].h,
    })),
  );
  const offsetX = beforeBounds.centerX - afterBounds.centerX;
  const offsetY = beforeBounds.centerY - afterBounds.centerY;
  return after.map(({ x, y }) => ({ x: x + offsetX, y: y + offsetY }));
};

const overlapsOnX = (a: LayoutRect, b: LayoutRect) =>
  a.x < b.x + b.w - EPSILON && b.x < a.x + a.w - EPSILON;

const overlapsOnY = (a: LayoutRect, b: LayoutRect) =>
  a.y < b.y + b.h - EPSILON && b.y < a.y + a.h - EPSILON;

export const rectsOverlap = (a: LayoutRect, b: LayoutRect) =>
  overlapsOnX(a, b) && overlapsOnY(a, b);

/**
 * Slides the rects together on one axis, towards the middle. Each pair for which
 * `mustSeparate` is true keeps its order on the axis and ends up without an
 * overlap on it.
 */
export const slideTogether = (
  rects: readonly LayoutRect[],
  axis: Axis,
  mustSeparate: (a: number, b: number) => boolean,
): LayoutRect[] => {
  const count = rects.length;
  const start = rects.map((rect) => rect[axis]);
  const size = rects.map((rect) => (axis === "x" ? rect.w : rect.h));
  const order = rects
    .map((_, index) => index)
    .sort((a, b) => start[a] + size[a] / 2 - start[b] - size[b] / 2 || a - b);

  // for each rect, the ones before and after it on the axis that it must clear
  const previous: number[][] = rects.map(() => []);
  const next: number[][] = rects.map(() => []);
  for (let i = 0; i < count; i++) {
    for (let j = i + 1; j < count; j++) {
      if (mustSeparate(order[i], order[j])) {
        next[order[i]].push(order[j]);
        previous[order[j]].push(order[i]);
      }
    }
  }

  // the range in which each rect can move while the layout stays at its shortest
  const lowest = new Array<number>(count).fill(0);
  let length = 0;
  for (const index of order) {
    for (const other of previous[index]) {
      lowest[index] = Math.max(lowest[index], lowest[other] + size[other]);
    }
    length = Math.max(length, lowest[index] + size[index]);
  }
  const highest = new Array<number>(count).fill(0);
  for (let i = count - 1; i >= 0; i--) {
    const index = order[i];
    highest[index] = length - size[index];
    for (const other of next[index]) {
      highest[index] = Math.min(highest[index], highest[other] - size[index]);
    }
  }

  // Both halves pack towards the middle, so that the slack ends up outside.
  const middle = length / 2;
  const isFirstHalf = rects.map(
    (_, index) => (lowest[index] + highest[index] + size[index]) / 2 <= middle,
  );
  const position = new Array<number>(count).fill(0);
  for (let i = count - 1; i >= 0; i--) {
    const index = order[i];
    if (!isFirstHalf[index]) {
      continue;
    }
    let value = Math.min(highest[index], middle);
    for (const other of next[index]) {
      if (isFirstHalf[other]) {
        value = Math.min(value, position[other] - size[index]);
      }
    }
    position[index] = Math.max(lowest[index], value);
  }
  for (const index of order) {
    if (isFirstHalf[index]) {
      continue;
    }
    position[index] = lowest[index];
    for (const other of previous[index]) {
      position[index] = Math.max(
        position[index],
        position[other] + size[other],
      );
    }
  }

  return rects.map((rect, index) => ({ ...rect, [axis]: position[index] }));
};

/** Slides the rects together on both axes. None of them passes through another. */
export const closeGaps = (
  rects: readonly LayoutRect[],
  passes = CLOSE_GAPS_PASSES,
): LayoutRect[] => {
  let result = [...rects];
  for (let pass = 0; pass < passes; pass++) {
    const beforeX = result;
    result = slideTogether(beforeX, "x", (a, b) =>
      overlapsOnY(beforeX[a], beforeX[b]),
    );
    const beforeY = result;
    result = slideTogether(beforeY, "y", (a, b) =>
      overlapsOnX(beforeY[a], beforeY[b]),
    );
  }
  return result;
};

/**
 * The share of clear "left of" and "above" relations between two rects that
 * still hold: 1 is all of them, and a random shuffle gives about 0.5.
 */
export const getOrderKept = (
  before: readonly LayoutRect[],
  after: readonly LayoutRect[],
): number => {
  let relations = 0;
  let kept = 0;
  const count = (wasApart: boolean, oldDelta: number, newDelta: number) => {
    if (wasApart) {
      relations++;
      if (oldDelta * newDelta >= -EPSILON) {
        kept++;
      }
    }
  };
  for (let i = 0; i < before.length; i++) {
    for (let j = i + 1; j < before.length; j++) {
      const halfWidths = (before[i].w + before[j].w) / 2;
      const halfHeights = (before[i].h + before[j].h) / 2;
      const oldX = before[j].x - before[i].x + (before[j].w - before[i].w) / 2;
      const oldY = before[j].y - before[i].y + (before[j].h - before[i].h) / 2;
      const newX = after[j].x - after[i].x + (after[j].w - after[i].w) / 2;
      const newY = after[j].y - after[i].y + (after[j].h - after[i].h) / 2;
      count(Math.abs(oldX) >= halfWidths, oldX, newX);
      count(Math.abs(oldY) >= halfHeights, oldY, newY);
    }
  }
  return relations === 0 ? 1 : kept / relations;
};

/** Lower is better: empty space, distance from the wanted shape, lost order. */
export const getLayoutCost = (
  before: readonly LayoutRect[],
  after: readonly LayoutRect[],
  aspectRatio: number | null,
): number => {
  const bounds = getRectBounds(after);
  const emptyShare = 1 - getTotalArea(after) / (bounds.w * bounds.h);
  const shapeError = aspectRatio
    ? Math.abs(Math.log(bounds.w / bounds.h / aspectRatio))
    : 0;
  return (
    emptyShare + SHAPE_WEIGHT * shapeError + (1 - getOrderKept(before, after))
  );
};

const hasOverlap = (rects: readonly LayoutRect[]) =>
  rects.some((rect, index) =>
    rects.some(
      (other, otherIndex) => otherIndex > index && rectsOverlap(rect, other),
    ),
  );

/** Whether each rect is linked to all others by rects that touch. */
const areAllConnected = (rects: readonly LayoutRect[]) => {
  const touches = (a: LayoutRect, b: LayoutRect) =>
    a.x <= b.x + b.w + TOUCH_TOLERANCE &&
    b.x <= a.x + a.w + TOUCH_TOLERANCE &&
    a.y <= b.y + b.h + TOUCH_TOLERANCE &&
    b.y <= a.y + a.h + TOUCH_TOLERANCE;
  const connected = rects.slice(0, 1);
  let rest = rects.slice(1);
  for (const rect of connected) {
    connected.push(...rest.filter((other) => touches(rect, other)));
    rest = rest.filter((other) => !touches(rect, other));
  }
  return rest.length === 0;
};

/** Whether the rects are packed already: linked by touching, with no overlap. */
export const isPacked = (rects: readonly LayoutRect[]) =>
  !hasOverlap(rects) && areAllConnected(rects);

/**
 * Picks between a packed layout as it is and the same layout with its last gaps
 * closed: sliding rects together can also make a layout worse.
 */
export const keepIfClosingIsWorse = (
  packed: readonly LayoutRect[],
  closed: LayoutRect[] | null,
  aspectRatio: number | null,
): LayoutRect[] =>
  closed &&
  getLayoutCost(packed, closed, aspectRatio) <=
    getLayoutCost(packed, packed, aspectRatio) + EPSILON
    ? closed
    : [...packed];

/**
 * The layout as it is, with only its gaps closed, or null when rects overlap.
 */
export const getClosedLayout = (
  rects: readonly LayoutRect[],
  aspectRatio: number | null,
): LayoutRect[] | null => {
  if (hasOverlap(rects)) {
    return null;
  }
  const closed = closeGaps(rects);
  return areAllConnected(rects)
    ? keepIfClosingIsWorse(rects, closed, aspectRatio)
    : closed;
};

/**
 * Returns the candidate with the lowest cost. `closed` is the layout that only
 * has its gaps closed: it wins unless a candidate is better by a clear margin, so
 * that a second run changes little.
 */
export const pickLayout = (
  before: readonly LayoutRect[],
  closed: LayoutRect[] | null,
  candidates: readonly LayoutRect[][],
  aspectRatio: number | null,
): LayoutRect[] => {
  const getCost = (layout: readonly LayoutRect[]) =>
    getLayoutCost(before, layout, aspectRatio);

  let best = closed ?? [...before];
  let bestCost = closed ? getCost(closed) - KEEP_AS_IS_MARGIN : Infinity;
  for (const layout of candidates) {
    const cost = getCost(layout);
    if (cost < bestCost) {
      best = layout;
      bestCost = cost;
    }
  }
  return best;
};
