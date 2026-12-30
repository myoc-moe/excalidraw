import {
  addGap,
  getLayoutCost,
  getOrderKept,
  getRectBounds,
  type LayoutOptions,
  type LayoutPosition,
  type LayoutRect,
} from "../arrange-algorithms/layout";
import {
  findSpacedGroups,
  settle,
  settleGroups,
} from "../arrange-algorithms/settle";
import { tighten } from "../arrange-algorithms/tighten";

const ALGORITHMS = { settle, settleGroups, tighten };

const createRandom = (seed: number) => {
  let value = seed * 7919 + 1;
  return () => (value = (value * 48271) % 2147483647) / 2147483647;
};

const createRandomBoard = (seed: number): LayoutRect[] => {
  const random = createRandom(seed);
  return Array.from({ length: 1 + Math.floor(random() * 15) }, () => ({
    x: random() * 2000 - 900,
    y: random() * 1500 - 400,
    w: 20 + random() * 400,
    h: 20 + random() * 400,
  }));
};

/** Rows of images with uneven sizes and spacing. */
const createLooseRows = (seed = 4): LayoutRect[] => {
  const random = createRandom(seed);
  return Array.from({ length: 24 }, (_, index) => ({
    x: (index % 6) * 300 + random() * 60,
    y: Math.floor(index / 6) * 300 + random() * 60,
    w: 120 + random() * 110,
    h: 120 + random() * 110,
  }));
};

const createCluster = (x: number, y: number): LayoutRect[] =>
  Array.from({ length: 6 }, (_, index) => ({
    x: x + (index % 3) * 120,
    y: y + Math.floor(index / 3) * 120,
    w: 100,
    h: 90,
  }));

const apply = (
  rects: readonly LayoutRect[],
  positions: readonly LayoutPosition[],
): LayoutRect[] =>
  rects.map((rect, index) => ({ ...rect, ...positions[index] }));

const run = (
  algorithm: (
    rects: readonly LayoutRect[],
    options: LayoutOptions,
  ) => LayoutPosition[],
  rects: readonly LayoutRect[],
  options: Partial<LayoutOptions> = {},
) => apply(rects, algorithm(rects, { gap: 8, aspectRatio: null, ...options }));

const getClearanceX = (a: LayoutRect, b: LayoutRect) =>
  Math.max(a.x - b.x - b.w, b.x - a.x - a.w);

const getClearanceY = (a: LayoutRect, b: LayoutRect) =>
  Math.max(a.y - b.y - b.h, b.y - a.y - a.h);

/** The distance between the two rects on the axis where they are apart. */
const getClearance = (a: LayoutRect, b: LayoutRect) =>
  Math.max(getClearanceX(a, b), getClearanceY(a, b));

const getSmallestClearance = (rects: readonly LayoutRect[]) => {
  let smallest = Infinity;
  rects.forEach((rect, index) => {
    for (const other of rects.slice(index + 1)) {
      smallest = Math.min(smallest, getClearance(rect, other));
    }
  });
  return smallest;
};

const getRatio = (rects: readonly LayoutRect[]) => {
  const bounds = getRectBounds(rects);
  return bounds.w / bounds.h;
};

describe.each(Object.entries(ALGORITHMS))("%s", (_, algorithm) => {
  it("leaves the exact gap on random boards, also after a second run", () => {
    for (let seed = 0; seed < 5; seed++) {
      const board = createRandomBoard(seed);
      for (const gap of [0, 8, 64]) {
        for (const aspectRatio of [null, 16 / 9]) {
          const result = run(algorithm, board, { gap, aspectRatio });
          if (board.length > 1) {
            expect(getSmallestClearance(result)).toBeCloseTo(gap, 3);
          }

          // a second run may move rects, but only to a layout that is as good
          const again = run(algorithm, result, { gap, aspectRatio });
          const arranged = addGap(result, gap);
          expect(
            getLayoutCost(arranged, addGap(again, gap), aspectRatio),
          ).toBeLessThanOrEqual(
            getLayoutCost(arranged, arranged, aspectRatio) + 0.001,
          );
        }
      }
    }
  });

  it("closes the gaps and keeps the order of a board with loose rows", () => {
    const board = createLooseRows();
    const result = run(algorithm, board);
    const before = getRectBounds(board);
    const after = getRectBounds(result);

    expect(after.w * after.h).toBeLessThan(before.w * before.h * 0.75);
    expect(getOrderKept(board, result)).toBeGreaterThan(0.9);
    expect(getSmallestClearance(result)).toBeCloseTo(8, 3);
  });

  it("keeps the middle of the board in place", () => {
    // the loose group shrinks much more than the tight one
    const unevenGroups = [
      ...Array.from({ length: 6 }, (_, index) => ({
        x: index * 220,
        y: 0,
        w: 100,
        h: 100,
      })),
      ...createCluster(3000, 0),
    ];
    for (const board of [createLooseRows(), unevenGroups]) {
      for (const aspectRatio of [null, 16 / 9]) {
        const before = getRectBounds(board);
        const after = getRectBounds(run(algorithm, board, { aspectRatio }));

        expect(after.centerX).toBeCloseTo(before.centerX, 3);
        expect(after.centerY).toBeCloseTo(before.centerY, 3);
      }
    }
  });

  it("leans to the wanted shape", () => {
    const board = createLooseRows();
    const landscape = getRatio(run(algorithm, board, { aspectRatio: 16 / 9 }));
    const portrait = getRatio(run(algorithm, board, { aspectRatio: 9 / 16 }));

    expect(landscape).toBeGreaterThan(1.4);
    expect(portrait).toBeLessThan(0.75);
  });

  it("gives the same result for the same board", () => {
    const board = createRandomBoard(3);
    expect(run(algorithm, board)).toEqual(run(algorithm, board));
  });

  it("does not move an arranged board again", () => {
    for (let seed = 0; seed < 5; seed++) {
      const arranged = run(algorithm, createLooseRows(seed));
      run(algorithm, arranged).forEach((rect, index) => {
        expect(rect.x).toBeCloseTo(arranged[index].x, 1);
        expect(rect.y).toBeCloseTo(arranged[index].y, 1);
      });
    }
  });

  it("keeps the order of an arranged board when the gap grows", () => {
    for (let seed = 0; seed < 5; seed++) {
      const arranged = run(algorithm, createLooseRows(seed));
      const wider = run(algorithm, arranged, { gap: 32 });
      expect(getSmallestClearance(wider)).toBeCloseTo(32, 3);
      expect(getOrderKept(arranged, wider)).toBeGreaterThan(0.95);
    }
  });

  it("changes the shape of an arranged board", () => {
    const arranged = run(algorithm, createLooseRows());
    const portrait = run(algorithm, arranged, { aspectRatio: 9 / 16 });
    expect(getRatio(arranged)).toBeGreaterThan(1);
    expect(getRatio(portrait)).toBeLessThan(0.75);
  });

  it("closes a gap that is only a little too wide", () => {
    const grid = Array.from({ length: 12 }, (_, index) => ({
      x: (index % 4) * 312,
      y: Math.floor(index / 4) * 312,
      w: 300,
      h: 300,
    }));
    expect(getSmallestClearance(run(algorithm, grid))).toBeCloseTo(8, 3);
  });

  it.each([5, 12, 20])("closes the gap of an image nudged by %d", (nudge) => {
    const grid = Array.from({ length: 12 }, (_, index) => ({
      x: (index % 4) * 308 + (index === 11 ? nudge : 0),
      y: Math.floor(index / 4) * 308,
      w: 300,
      h: 300,
    }));
    const result = run(algorithm, grid);
    expect(getClearance(result[10], result[11])).toBeCloseTo(8, 3);
  });

  it("handles lines in one row with space between them", () => {
    const lines = [
      { x: 0, y: 0, w: 20, h: 0 },
      { x: 35, y: 0, w: 37, h: 0 },
      { x: 672, y: 0, w: 140, h: 0 },
    ];
    const result = run(algorithm, lines);
    expect(result.every(({ x, y }) => Number.isFinite(x + y))).toBe(true);
    expect(getSmallestClearance(result)).toBeGreaterThan(7.999);
  });

  it("handles no rects, one rect, stacked rects and lines", () => {
    expect(run(algorithm, [])).toEqual([]);

    const single = [{ x: 5, y: 7, w: 10, h: 20 }];
    expect(run(algorithm, single)).toEqual(single);

    const stacked = Array.from({ length: 5 }, () => ({
      x: 0,
      y: 0,
      w: 50,
      h: 50,
    }));
    expect(getSmallestClearance(run(algorithm, stacked))).toBeCloseTo(8, 3);

    const lines = [
      { x: 0, y: 0, w: 100, h: 0 },
      { x: 20, y: 0, w: 0, h: 100 },
      { x: 40, y: 50, w: 100, h: 0 },
    ];
    for (const { x, y } of run(algorithm, lines, { gap: 0 })) {
      expect(Number.isFinite(x) && Number.isFinite(y)).toBe(true);
    }
  });
});

describe("groups", () => {
  const board = [
    ...createCluster(0, 0),
    ...createCluster(1000, 50),
    ...createCluster(400, 900),
  ];

  const getGroupSizes = (rects: readonly LayoutRect[]) =>
    findSpacedGroups(rects).map((group) => group.length);

  it("finds the groups by the space between them", () => {
    expect(getGroupSizes(board)).toEqual([6, 6, 6]);
    expect(getGroupSizes(createLooseRows())).toEqual([24]);
    expect(findSpacedGroups([])).toEqual([]);
  });

  it("keeps the groups apart, also after a second run", () => {
    const arranged = run(settleGroups, board);
    expect(getGroupSizes(arranged)).toEqual([6, 6, 6]);
    expect(getGroupSizes(run(settleGroups, arranged))).toEqual([6, 6, 6]);
  });

  const getGroupBounds = (
    groups: readonly LayoutRect[][],
    rects: readonly LayoutRect[],
  ) => {
    let start = 0;
    return groups.map((group) =>
      getRectBounds(rects.slice(start, (start += group.length))),
    );
  };

  describe("on random boards of scattered groups", () => {
    const GAP = 16;
    const GROUP_GAP = 80;

    /** Groups of 2 to 8 images, with more space between them than inside. */
    const createScatteredGroups = (seed: number, count: number) => {
      const random = createRandom(seed * 31 + count);
      const side = 900 * Math.sqrt(count);
      const groups: LayoutRect[][] = [];
      while (groups.length < count) {
        const columns = 1 + Math.floor(random() * 4);
        const cell = 120 + random() * 120;
        const [left, top] = [random() * side * 1.3, random() * side];
        const group = Array.from(
          { length: 2 + Math.floor(random() * 7) },
          (_, index) => ({
            x: left + (index % columns) * cell,
            y: top + Math.floor(index / columns) * cell,
            w: (cell - 20) * (0.8 + random() * 0.2),
            h: (cell - 20) * (0.8 + random() * 0.2),
          }),
        );
        const bounds = getRectBounds(group);
        if (
          groups.every(
            (other) => getClearance(bounds, getRectBounds(other)) >= 160,
          )
        ) {
          groups.push(group);
        }
      }
      return groups;
    };

    it.each([
      [3, null],
      [6, null],
      [9, null],
      [3, 16 / 9],
      [6, 16 / 9],
      [9, 16 / 9],
    ])("keeps %i groups on their sides, shape %s", (count, aspectRatio) => {
      for (let seed = 0; seed < 20; seed++) {
        const groups = createScatteredGroups(seed, count);
        const board = groups.flat();
        expect(getGroupSizes(board).length).toBe(count);
        const result = run(settleGroups, board, { gap: GAP, aspectRatio });
        const before = getGroupBounds(groups, board);
        const after = getGroupBounds(groups, result);

        // every clear left/right and above/below relation still holds
        expect(getOrderKept(before, after)).toBe(1);
        expect(getSmallestClearance(after)).toBeGreaterThan(GROUP_GAP - 0.001);

        for (let a = 0; a < count; a++) {
          for (let b = a + 1; b < count; b++) {
            // side by side stays side by side, and stacked stays stacked
            if (getClearanceY(before[a], before[b]) < 0) {
              expect(getClearanceX(after[a], after[b])).toBeGreaterThan(
                GROUP_GAP - 0.001,
              );
            }
            if (getClearanceX(before[a], before[b]) < 0) {
              expect(getClearanceY(after[a], after[b])).toBeGreaterThan(
                GROUP_GAP - 0.001,
              );
            }
          }
        }
      }
    });
  });

  const createGrid = (x: number, y: number, columns: number, rows: number) =>
    Array.from({ length: columns * rows }, (_, index) => ({
      x: x + (index % columns) * 108,
      y: y + Math.floor(index / columns) * 108,
      w: 100,
      h: 100,
    }));

  it("keeps groups of different widths lined up in their columns", () => {
    const columns = [
      createGrid(108, 0, 2, 2),
      createGrid(0, 700, 4, 2),
      createGrid(1200, 0, 3, 2),
      createGrid(1308, 800, 1, 2),
    ];
    const board = columns.flat();
    const arranged = run(settleGroups, board);
    const centers = getGroupBounds(columns, arranged).map(
      ({ centerX }) => centerX,
    );
    expect(centers[0]).toBeCloseTo(centers[1], 3);
    expect(centers[2]).toBeCloseTo(centers[3], 3);
    run(settleGroups, arranged).forEach((rect, index) => {
      expect(rect.x).toBeCloseTo(arranged[index].x, 1);
      expect(rect.y).toBeCloseTo(arranged[index].y, 1);
    });
  });

  it("keeps a group with room to move at its old share of the width", () => {
    // the middle small group stays near the middle of the wide one
    const groups = [
      createGrid(0, 0, 12, 1),
      createGrid(0, 600, 2, 2),
      createGrid(540, 600, 2, 2),
      createGrid(1080, 600, 2, 2),
    ];
    const after = getGroupBounds(groups, run(settleGroups, groups.flat()));
    expect(after[2].centerX).toBeCloseTo(after[0].centerX, 3);
    expect(after[1].x).toBeCloseTo(after[0].x, 3);
    expect(after[3].x + after[3].w).toBeCloseTo(after[0].x + after[0].w, 3);
  });

  it("keeps the groups when the gap changes", () => {
    const arranged = run(settleGroups, board);
    for (const gap of [0, 10, 16, 24]) {
      expect(getGroupSizes(run(settleGroups, arranged, { gap }))).toEqual([
        6, 6, 6,
      ]);
    }
  });

  it("keeps the groups when a rect moves a little", () => {
    const moved = run(settleGroups, board);
    moved[5] = { ...moved[5], x: moved[5].x + 5 };
    expect(getGroupSizes(run(settleGroups, moved))).toEqual([6, 6, 6]);
  });

  it("does not move arranged groups again", () => {
    const arranged = run(settleGroups, board);
    run(settleGroups, arranged).forEach((rect, index) => {
      expect(rect.x).toBeCloseTo(arranged[index].x, 1);
      expect(rect.y).toBeCloseTo(arranged[index].y, 1);
    });
  });

  it("keeps a group inside a ring of other rects", () => {
    const ring = Array.from({ length: 36 }, (_, index) => {
      const side = Math.floor(index / 9);
      const step = (index % 9) * 110;
      const [x, y] = [
        [step, 0],
        [990, step],
        [990 - step, 990],
        [0, 990 - step],
      ][side];
      return { x, y, w: 100, h: 100 };
    });
    const inner = [0, 1, 2, 3].map((index) => ({
      x: 440 + (index % 2) * 110,
      y: 440 + Math.floor(index / 2) * 110,
      w: 100,
      h: 100,
    }));
    const board = [...ring, ...inner];
    expect(getGroupSizes(board)).toEqual([36, 4]);
    expect(getOrderKept(board, run(settleGroups, board))).toBeGreaterThan(0.9);
  });

  it("is the same as settle without clear groups", () => {
    const rows = createLooseRows();
    expect(run(settleGroups, rows)).toEqual(run(settle, rows));
  });
});
