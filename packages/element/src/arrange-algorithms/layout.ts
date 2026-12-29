/**
 * Shared parts of the arrange algorithms that keep the current layout
 * (`settle.ts`, `keepOrder.ts`, `tighten.ts`).
 */

export type LayoutRect = { x: number; y: number; w: number; h: number };

export type LayoutPosition = { x: number; y: number };

export type LayoutOptions = {
  gap: number;
  /** width / height that the result should lean to, or null for no bias */
  aspectRatio: number | null;
};

export type Axis = "x" | "y";

/** Rounding errors below this do not count as an overlap. */
export const EPSILON = 1e-6;

/** Moves below this are not visible to a user. */
export const MOVE_TOLERANCE = 0.01;

const SHAPE_WEIGHT = 1.2;

/**
 * How much better another layout must be to win from the current one with its
 * gaps closed. For a board that is arranged already it is a lot, so that a second
 * run does not shuffle it.
 */
const KEEP_MARGIN = 0.03;
const KEEP_ARRANGED_MARGIN = 0.15;

/** Below this shape error, an arranged board has the wanted shape. */
const MAX_ARRANGED_SHAPE_ERROR = 0.15;

/** Sliding stops when nothing moves any more, which takes only a few passes. */
const MAX_SLIDE_PASSES = 20;

const MAX_SPREAD = 2;

/**
 * How much more a pair counts as side by side than as stacked. Above 1 the
 * result gets wider, below 1 it gets taller.
 */
export const SIDE_BY_SIDE_BIASES = Array.from(
  { length: 13 },
  (_, index) => 2 ** ((index - 6) / 1.5),
);

export const getSize = (rect: LayoutRect, axis: Axis) =>
  axis === "x" ? rect.w : rect.h;

export const getCenter = (rect: LayoutRect, axis: Axis) =>
  rect[axis] + getSize(rect, axis) / 2;

/** The distance between two centers on an axis, where 1 is touching. */
export const getCenterDistance = (a: LayoutRect, b: LayoutRect, axis: Axis) =>
  Math.abs(getCenter(a, axis) - getCenter(b, axis)) /
  ((getSize(a, axis) + getSize(b, axis)) / 2);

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

export const overlapsOnX = (a: LayoutRect, b: LayoutRect) =>
  a.x < b.x + b.w - EPSILON && b.x < a.x + a.w - EPSILON;

export const overlapsOnY = (a: LayoutRect, b: LayoutRect) =>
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

/** Whether both layouts are the same, apart from where they are on the canvas. */
const isSameLayout = (
  a: readonly LayoutPosition[],
  b: readonly LayoutPosition[],
) =>
  a.every(
    ({ x, y }, index) =>
      Math.abs(x - a[0].x - b[index].x + b[0].x) < MOVE_TOLERANCE &&
      Math.abs(y - a[0].y - b[index].y + b[0].y) < MOVE_TOLERANCE,
  );

/** Slides the rects together on both axes. None of them passes through another. */
export const closeGaps = (rects: readonly LayoutRect[]): LayoutRect[] => {
  let result = [...rects];
  for (let pass = 0; pass < MAX_SLIDE_PASSES; pass++) {
    const beforeX = result;
    const beforeY = slideTogether(beforeX, "x", (a, b) =>
      overlapsOnY(beforeX[a], beforeX[b]),
    );
    result = slideTogether(beforeY, "y", (a, b) =>
      overlapsOnX(beforeY[a], beforeY[b]),
    );
    if (isSameLayout(beforeX, result)) {
      break;
    }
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

/** 0 for the wanted shape, or for no wanted shape. */
const getShapeError = (
  rects: readonly LayoutRect[],
  aspectRatio: number | null,
) => {
  const bounds = getRectBounds(rects);
  return aspectRatio
    ? Math.abs(Math.log(bounds.w / bounds.h / aspectRatio))
    : 0;
};

/** Lower is better: empty space, distance from the wanted shape, lost order. */
export const getLayoutCost = (
  before: readonly LayoutRect[],
  after: readonly LayoutRect[],
  aspectRatio: number | null,
): number => {
  const bounds = getRectBounds(after);
  const emptyShare = 1 - getTotalArea(after) / (bounds.w * bounds.h);
  return (
    emptyShare +
    SHAPE_WEIGHT * getShapeError(after, aspectRatio) +
    (1 - getOrderKept(before, after))
  );
};

/**
 * How much the distances between the centers must grow until no rects overlap.
 * It is 1 when none do.
 */
const getSpread = (rects: readonly LayoutRect[]): number => {
  let spread = 1;
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      if (rectsOverlap(a, b)) {
        const distanceX = Math.abs(a.x + a.w / 2 - b.x - b.w / 2);
        const distanceY = Math.abs(a.y + a.h / 2 - b.y - b.h / 2);
        spread = Math.max(
          spread,
          Math.min((a.w + b.w) / 2 / distanceX, (a.h + b.h) / 2 / distanceY),
        );
      }
    }
  }
  return spread;
};

/**
 * The layout with only its gaps closed. If rects overlap a little, for example
 * because the gap is larger than in the last run, it spreads them first. If they
 * overlap a lot, there is no layout to keep and it returns null.
 */
export const getClosedLayout = (
  rects: readonly LayoutRect[],
): LayoutRect[] | null => {
  const spread = getSpread(rects);
  if (spread > MAX_SPREAD) {
    return null;
  }
  return closeGaps(
    spread === 1
      ? rects
      : rects.map((rect) => ({
          ...rect,
          x: (rect.x + rect.w / 2) * spread - rect.w / 2,
          y: (rect.y + rect.h / 2) * spread - rect.h / 2,
        })),
  );
};

/**
 * Returns the candidate with the lowest cost. `closed` is the current layout with
 * only its gaps closed. It wins unless a candidate is better by a margin.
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
  let bestCost = Infinity;
  if (closed) {
    const isArranged =
      isSameLayout(before, closed) &&
      getShapeError(before, aspectRatio) < MAX_ARRANGED_SHAPE_ERROR;
    bestCost =
      getCost(closed) - (isArranged ? KEEP_ARRANGED_MARGIN : KEEP_MARGIN);
  }
  for (const layout of candidates) {
    const cost = getCost(layout);
    if (cost < bestCost) {
      best = layout;
      bestCost = cost;
    }
  }
  return best;
};
