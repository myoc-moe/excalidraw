import { clamp } from "@excalidraw/math";

import {
  EPSILON,
  addGap,
  closeGaps,
  getClosedLayout,
  getRectBounds,
  getTotalArea,
  keepCenter,
  pickLayout,
  rectsOverlap,
  SIDE_BY_SIDE_BIASES,
  type LayoutOptions,
  type LayoutPosition,
  type LayoutRect,
} from "./layout";
import { closeGapsInOrder } from "./keepOrder";

/** One way to settle the rects. `settle` tries several and keeps the best. */
type Attempt = {
  /** the share of the target box that the rects should fill */
  fill: number;
  /** how far out in the target box the outer rects aim */
  spread: number;
  /** how much a place outside the target box costs */
  boxPull: number;
  /** place large rects earlier than their distance from the middle says */
  largeFirst: boolean;
};

const combineAttempts = (
  fills: number[],
  spreads: number[],
  boxPulls: number[],
): Attempt[] =>
  fills.flatMap((fill) =>
    spreads.flatMap((spread) =>
      boxPulls.flatMap((boxPull) =>
        [false, true].map((largeFirst) => ({
          fill,
          spread,
          boxPull,
          largeFirst,
        })),
      ),
    ),
  );

const ATTEMPTS = combineAttempts([0.98, 0.9, 0.8, 0.7], [1, 0.85], [1, 4]);
/** For many rects, where each attempt takes long and they differ less. */
const FEW_ATTEMPTS = combineAttempts([0.9, 0.8], [1], [4]);
const MAX_RECTS_FOR_ALL_ATTEMPTS = 50;

/** How many of the nearest placed rects can form a corner to settle into. */
const CORNER_NEIGHBOURS = 14;

const overlapsAny = (rect: LayoutRect, others: readonly LayoutRect[]) => {
  for (const other of others) {
    if (rectsOverlap(rect, other)) {
      return true;
    }
  }
  return false;
};

/**
 * Finds the free place that touches a placed rect and costs the least: near the
 * target, and inside the box.
 */
const findPlace = (
  rect: LayoutRect,
  target: LayoutPosition,
  placed: readonly LayoutRect[],
  box: LayoutRect,
  boxPull: number,
): LayoutRect => {
  const { w, h } = rect;
  const diagonal = Math.hypot(box.w, box.h);
  const best = { x: target.x, y: target.y, w, h };
  let bestCost = Infinity;
  let placedNearestFirst: LayoutRect[] = [];

  const consider = (x: number, y: number) => {
    const outside =
      (Math.max(0, box.x - x) + Math.max(0, x + w - box.x - box.w)) / box.w +
      (Math.max(0, box.y - y) + Math.max(0, y + h - box.y - box.h)) / box.h;
    const cost =
      Math.hypot(x - target.x, y - target.y) / diagonal + boxPull * outside;
    // the overlap test is the slow part, so it runs only for a better place
    if (
      cost < bestCost - 1e-9 &&
      !overlapsAny({ x, y, w, h }, placedNearestFirst)
    ) {
      bestCost = cost;
      best.x = x;
      best.y = y;
    }
  };

  if (placed.length === 0) {
    return best;
  }

  // Nearest first: a good place turns up early, and rules out most others.
  const nearestFirst = placed
    .map((other) => ({
      other,
      distance: Math.hypot(
        other.x + other.w / 2 - target.x - w / 2,
        other.y + other.h / 2 - target.y - h / 2,
      ),
      reach: Math.hypot(other.w + w, other.h + h) / 2,
    }))
    .sort((a, b) => a.distance - b.distance);
  placedNearestFirst = nearestFirst.map(({ other }) => other);

  // along a side of one rect
  for (const { other, distance, reach } of nearestFirst) {
    // every place that touches this rect is farther away than the best one
    if ((distance - reach) / diagonal >= bestCost) {
      continue;
    }
    const right = other.x + other.w;
    const bottom = other.y + other.h;
    for (const x of [other.x - w, right]) {
      consider(x, clamp(target.y, other.y - h, bottom));
      consider(x, other.y);
      consider(x, bottom - h);
    }
    for (const y of [other.y - h, bottom]) {
      consider(clamp(target.x, other.x - w, right), y);
      consider(other.x, y);
      consider(right - w, y);
    }
  }

  // in a corner between two rects
  const nearest = placedNearestFirst.slice(0, CORNER_NEIGHBOURS);
  for (const beside of nearest) {
    for (const stacked of nearest) {
      if (beside !== stacked) {
        for (const x of [beside.x + beside.w, beside.x - w]) {
          consider(x, stacked.y + stacked.h);
          consider(x, stacked.y - h);
        }
      }
    }
  }
  return best;
};

/**
 * Squeezes the map of centers into a box of the wanted shape. Then places the
 * rects from the middle outwards, each one near its place on that map.
 */
const runAttempt = (
  rects: readonly LayoutRect[],
  aspectRatio: number,
  { fill, spread, boxPull, largeFirst }: Attempt,
): LayoutRect[] => {
  const bounds = getRectBounds(rects);
  const totalArea = getTotalArea(rects);
  const boxArea = totalArea / fill;
  const w = Math.max(
    Math.sqrt(boxArea * aspectRatio),
    ...rects.map((rect) => rect.w),
  );
  const h = Math.max(boxArea / w, ...rects.map((rect) => rect.h));
  const box = { x: bounds.centerX - w / 2, y: bounds.centerY - h / 2, w, h };

  // The edges of the old layout map to the edges of the box.
  const items = rects.map((rect, index) => {
    const fromCenterX = rect.x + rect.w / 2 - bounds.centerX;
    const fromCenterY = rect.y + rect.h / 2 - bounds.centerY;
    const offsetX =
      (fromCenterX / Math.max(1, bounds.w - rect.w)) * (w - rect.w) * spread;
    const offsetY =
      (fromCenterY / Math.max(1, bounds.h - rect.h)) * (h - rect.h) * spread;
    const headStart = largeFirst
      ? 0.6 * Math.sqrt((rect.w * rect.h) / totalArea)
      : 0;
    return {
      index,
      rect,
      target: {
        x: bounds.centerX + offsetX - rect.w / 2,
        y: bounds.centerY + offsetY - rect.h / 2,
      },
      rank: Math.hypot(offsetX / w, offsetY / h) - headStart,
    };
  });

  const placed: LayoutRect[] = [];
  const result = new Array<LayoutRect>(rects.length);
  for (const { index, rect, target } of items.sort(
    (a, b) => a.rank - b.rank || a.index - b.index,
  )) {
    result[index] = findPlace(rect, target, placed, box, boxPull);
    placed.push(result[index]);
  }
  return closeGaps(result);
};

/** `rectCount` is the number of rects on the whole board. */
const settleWithAttempts = (
  rects: readonly LayoutRect[],
  { gap, aspectRatio }: LayoutOptions,
  rectCount: number,
): LayoutPosition[] => {
  if (rects.length < 2) {
    return rects.map(({ x, y }) => ({ x, y }));
  }
  const before = addGap(rects, gap);
  const bounds = getRectBounds(before);
  const boxAspectRatio = aspectRatio || clamp(bounds.w / bounds.h, 1 / 3, 3);
  const attempts =
    rectCount > MAX_RECTS_FOR_ALL_ATTEMPTS ? FEW_ATTEMPTS : ATTEMPTS;
  const candidates = attempts.map((attempt) =>
    runAttempt(before, boxAspectRatio, attempt),
  );
  return keepCenter(
    rects,
    pickLayout(before, getClosedLayout(before), candidates, aspectRatio),
  );
};

/** Closes the gaps and keeps each rect near its old neighbours. */
export const settle = (
  rects: readonly LayoutRect[],
  options: LayoutOptions,
): LayoutPosition[] => settleWithAttempts(rects, options, rects.length);

/**
 * Space below this never separates groups. It does not depend on the gap, so that
 * a run with a larger gap still finds the groups of the last run.
 */
const MIN_GROUP_DISTANCE = 24;

/**
 * The gap to leave between groups. It is well above the minimum distance, so that
 * a rect that is moved a little does not join two groups.
 */
const getGroupGap = (gap: number) => Math.max(gap * 5, 40);

/** How much the spacing must grow between groups, compared to inside them. */
const MIN_SPACING_JUMP = 1.8;

const getDistance = (a: LayoutRect, b: LayoutRect) =>
  Math.hypot(
    Math.max(0, a.x - b.x - b.w, b.x - a.x - a.w),
    Math.max(0, a.y - b.y - b.h, b.y - a.y - a.h),
  );

/**
 * Finds groups of rects by the empty space between them. It links the rects with
 * the shortest links that connect all of them, and cuts them from the first
 * clear jump in their length. Space below `MIN_GROUP_DISTANCE` never separates groups.
 * Returns the indices of the rects in each group.
 */
export const findSpacedGroups = (rects: readonly LayoutRect[]): number[][] => {
  const links: { from: number; to: number; distance: number }[] = [];
  const open = new Map(
    rects
      .slice(1)
      .map((rect, index) => [
        index + 1,
        { from: 0, distance: getDistance(rects[0], rect) },
      ]),
  );
  while (open.size > 0) {
    const [to, link] = [...open].reduce((a, b) =>
      b[1].distance < a[1].distance ? b : a,
    );
    open.delete(to);
    links.push({ to, ...link });
    for (const [index, other] of open) {
      const distance = getDistance(rects[to], rects[index]);
      if (distance < other.distance) {
        open.set(index, { from: to, distance });
      }
    }
  }

  const distances = links.map((link) => link.distance).sort((a, b) => a - b);
  const firstLong = distances.findIndex(
    (distance, index) =>
      index > 0 &&
      distance >= MIN_GROUP_DISTANCE - EPSILON &&
      // the 10 keeps a jump between two tiny distances from counting
      (distance + 10) / (distances[index - 1] + 10) > MIN_SPACING_JUMP,
  );
  const maxDistance = firstLong === -1 ? Infinity : distances[firstLong - 1];

  // Each link starts at a rect that is already in a group.
  const groups = rects.length > 0 ? [[0]] : [];
  const groupOf = new Map([[0, groups[0]]]);
  for (const { from, to, distance } of links) {
    const group = distance <= maxDistance ? groupOf.get(from)! : [];
    if (group.length === 0) {
      groups.push(group);
    }
    group.push(to);
    groupOf.set(to, group);
  }
  return groups;
};

const withPositions = (
  rects: readonly LayoutRect[],
  positions: readonly LayoutPosition[],
): LayoutRect[] =>
  rects.map((rect, index) => ({
    ...rect,
    x: positions[index].x,
    y: positions[index].y,
  }));

/**
 * Joins groups whose bounds overlap, such as a ring around another group. Groups
 * are placed by their bounds, so those would be pulled apart.
 */
const joinOverlappingGroups = (
  rects: readonly LayoutRect[],
  groups: number[][],
): number[][] => {
  const bounds = groups.map((group) =>
    getRectBounds(group.map((index) => rects[index])),
  );
  for (let i = 0; i < groups.length; i++) {
    for (let j = i + 1; j < groups.length; j++) {
      if (rectsOverlap(bounds[i], bounds[j])) {
        const others = groups.filter((_, index) => index !== i && index !== j);
        // the joined group is larger, so it can overlap more groups
        return joinOverlappingGroups(rects, [
          [...groups[i], ...groups[j]],
          ...others,
        ]);
      }
    }
  }
  return groups;
};

/** Moves each group as a whole, so that its bounds start at its position. */
const placeGroups = (
  arrangedGroups: readonly LayoutRect[][],
  boxes: readonly LayoutRect[],
  positions: readonly LayoutPosition[],
): LayoutRect[][] =>
  arrangedGroups.map((group, index) =>
    group.map((rect) => ({
      ...rect,
      x: rect.x + positions[index].x - boxes[index].x,
      y: rect.y + positions[index].y - boxes[index].y,
    })),
  );

/**
 * Settles each group of rects, then moves the groups together, with a wider gap.
 * The groups stay where they are relative to each other, also when that leaves
 * more empty space. Without clear groups it is the same as `settle`.
 */
export const settleGroups = (
  rects: readonly LayoutRect[],
  options: LayoutOptions,
): LayoutPosition[] => {
  const { gap, aspectRatio } = options;
  const groups = joinOverlappingGroups(rects, findSpacedGroups(rects));
  if (groups.length < 2) {
    return settle(rects, options);
  }
  const groupRects = groups.map((group) => group.map((index) => rects[index]));
  const groupGap = getGroupGap(gap);

  /** Puts the rects of all groups back in the order of `rects`, with their gap. */
  const toLayout = (placedGroups: readonly LayoutRect[][]) => {
    const layout = new Array<LayoutRect>(rects.length);
    groups.forEach((group, groupIndex) =>
      group.forEach((rectIndex, index) => {
        layout[rectIndex] = placedGroups[groupIndex][index];
      }),
    );
    return addGap(layout, gap);
  };

  const oldBounds = groupRects.map(getRectBounds);

  /** Moves the groups together, in the order in which they are now. */
  const closeGroups = (
    arrangedGroups: readonly LayoutRect[][],
    sideBySideBias: number | null,
  ) => {
    const boxes = arrangedGroups.map(getRectBounds);
    return toLayout(
      placeGroups(
        arrangedGroups,
        boxes,
        closeGapsInOrder(oldBounds, addGap(boxes, groupGap), sideBySideBias),
      ),
    );
  };

  /** The current layout, with only the gaps in and between the groups closed. */
  const getClosedGroups = () => {
    const closedGroups: LayoutRect[][] = [];
    for (const group of groupRects) {
      const closed = getClosedLayout(addGap(group, gap));
      if (!closed) {
        return null;
      }
      closedGroups.push(withPositions(group, keepCenter(group, closed)));
    }
    const boxes = addGap(closedGroups.map(getRectBounds), groupGap);
    const hasOverlap = boxes.some((box, index) =>
      overlapsAny(box, boxes.slice(index + 1)),
    );
    return closeGroups(closedGroups, hasOverlap ? 1 : null);
  };

  // A group may take another shape, if that helps to reach the wanted one.
  const groupAspectRatios = aspectRatio
    ? [null, 1, aspectRatio, 1 / aspectRatio]
    : [null];
  const candidates = groupAspectRatios.flatMap((groupAspectRatio) => {
    const settledGroups = groupRects.map((group) =>
      withPositions(
        group,
        settleWithAttempts(
          group,
          { gap, aspectRatio: groupAspectRatio },
          rects.length,
        ),
      ),
    );
    return SIDE_BY_SIDE_BIASES.map((bias) => closeGroups(settledGroups, bias));
  });
  return keepCenter(
    rects,
    pickLayout(addGap(rects, gap), getClosedGroups(), candidates, aspectRatio),
  );
};
