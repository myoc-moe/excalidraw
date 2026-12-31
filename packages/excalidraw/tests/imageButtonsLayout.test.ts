import {
  IMAGE_BUTTON_METRICS,
  getImageButtonMaxWidth,
  getToolbarStrips,
  layoutImageButtons,
} from "../components/imageButtonsLayout";

import type { Outline } from "../components/imageButtonsLayout";

type TestStack = {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
  labels: string[];
};

const VIEW = { width: 1000, height: 800 };
const STRIPS = { left: 0, top: 64, right: 0, bottom: 50 };

const outlineOf = (
  [left, top, right, bottom]: readonly [number, number, number, number],
  angle = 0,
): Outline => {
  const x = (left + right) / 2;
  const y = (top + bottom) / 2;
  const [w, h] = [(right - left) / 2, (bottom - top) / 2];
  const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
  return [
    [-w, -h],
    [w, -h],
    [w, h],
    [-w, h],
  ].map(([a, b]) => [x + a * cos - b * sin, y + a * sin + b * cos] as const);
};
const { mouse, touch } = IMAGE_BUTTON_METRICS;

const layout = (stacks: TestStack[], metrics = mouse, strips = STRIPS) =>
  layoutImageButtons(
    stacks.map(({ left, top, right, bottom, ...rest }) => ({
      ...rest,
      outline: outlineOf([left, top, right, bottom]),
    })),
    VIEW,
    strips,
    metrics,
  ).map(({ stack: { id, labels }, right, bottom, compact }) => {
    const width = Math.max(
      ...labels.map((label) => getImageButtonMaxWidth(label, compact, metrics)),
    );
    const height = labels.length * (metrics.size + metrics.gap) - metrics.gap;
    return {
      id,
      left: right - width,
      right,
      top: bottom - height,
      bottom,
      compact,
    };
  });

const stack = (
  id: string,
  [left, top, right, bottom]: readonly [number, number, number, number],
  labels: string[] = ["6.2 MB"],
): TestStack => ({ id, left, top, right, bottom, labels });

const expectNoOverlap = (rects: ReturnType<typeof layout>) => {
  for (const [index, a] of rects.entries()) {
    for (const b of rects.slice(index + 1)) {
      const overlaps =
        a.left < b.right &&
        b.left < a.right &&
        a.top < b.bottom &&
        b.top < a.bottom;
      expect({ a: a.id, b: b.id, overlaps }).toEqual({
        a: a.id,
        b: b.id,
        overlaps: false,
      });
    }
  }
};

describe("layoutImageButtons", () => {
  it("puts the buttons in the bottom right corner of the image", () => {
    const [placed] = layout([stack("a", [100, 100, 500, 400])]);
    expect(placed.right).toBe(500 - mouse.inset);
    expect(placed.bottom).toBe(400 - mouse.inset);
    expect(placed.compact).toBe(false);
  });

  it("keeps the corner of the front image and moves the buttons behind it up", () => {
    const [front, back] = layout([
      stack("back", [100, 100, 500, 400]),
      stack("front", [90, 90, 500, 400]),
    ]);
    expect(front.id).toBe("front");
    expect(front.bottom).toBe(400 - mouse.inset);
    expect(back.bottom).toBe(front.top - mouse.gap);
  });

  it.each([
    ["mouse", mouse],
    ["touch", touch],
  ])(
    "never lets buttons cover each other or leave their image (%s)",
    (_, metrics) => {
      // corners that are close to each other in both directions
      const stacks = Array.from({ length: 24 }, (_, index) =>
        stack(
          `image-${index}`,
          [
            50 + (index % 5) * 13,
            20 + (index % 3) * 7,
            500 + (index % 6) * 29,
            700 + (index % 4) * 11,
          ],
          index % 2 ? ["6.2 MB"] : ["Load Large GIF", "3.4 MB"],
        ),
      );
      const rects = layout(stacks, metrics);
      expect(rects.length).toBeGreaterThan(8);
      expectNoOverlap(rects);
      for (const { id, top } of rects) {
        const image = stacks.find((other) => other.id === id)!;
        expect(top).toBeGreaterThanOrEqual(Math.max(image.top, STRIPS.top));
      }
    },
  );

  it("shows no more buttons than fit on copies on one spot", () => {
    const rects = layout(
      Array.from({ length: 8 }, (_, index) =>
        stack(`copy-${index}`, [300, 500, 420, 580]),
      ),
    );
    expect(rects.map(({ id }) => id)).toEqual(["copy-7", "copy-6"]);
  });

  it("shows no button when two do not fit on the image", () => {
    expect(
      layout([stack("a", [100, 500, 400, 550], ["Load Large GIF", "6 MB"])]),
    ).toEqual([]);
  });

  it("shows only icons on an image that is too narrow for the label", () => {
    expect(layout([stack("a", [100, 100, 170, 400])])[0].compact).toBe(true);
  });

  it.each([0.1, -0.1, 0.5, -0.5, Math.PI / 4, 1.5, Math.PI, 4])(
    "keeps the button on an image that is turned by %s",
    (angle) => {
      const outline = outlineOf([300, 200, 700, 500], angle);
      const [placed] = layoutImageButtons(
        [{ outline, labels: ["6.2 MB"] }],
        VIEW,
        STRIPS,
        mouse,
      );
      const width = getImageButtonMaxWidth("6.2 MB", false, mouse);
      const { right, bottom } = placed;
      // turned back, each corner of the button is in the upright image
      for (const [x, y] of [
        [right, bottom],
        [right - width, bottom],
        [right, bottom - mouse.size],
        [right - width, bottom - mouse.size],
      ]) {
        const [dx, dy] = [x - 500, y - 350];
        const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
        expect(Math.abs(dx * cos + dy * sin)).toBeLessThanOrEqual(200);
        expect(Math.abs(dy * cos - dx * sin)).toBeLessThanOrEqual(150);
      }
      // in the bottom right part
      expect(right - width / 2).toBeGreaterThan(500);
      expect(bottom - mouse.size / 2).toBeGreaterThan(350);
    },
  );

  it.each([
    [0, 64],
    [1000, 64],
    [0, 750],
  ])(
    "finds room in the visible triangle of a turned image (%s, %s)",
    (x, y) => {
      // a square with a half diagonal of 600, around a corner of the free area
      const half = 600 / Math.SQRT2;
      const outline = outlineOf(
        [x - half, y - half, x + half, y + half],
        Math.PI / 4,
      );
      expect(
        layoutImageButtons(
          [{ outline, labels: ["6 MB"] }],
          VIEW,
          STRIPS,
          mouse,
        ),
      ).toHaveLength(1);
    },
  );

  it("shows no button when the toolbars take all of the view", () => {
    expect(
      layout([stack("a", [0, 0, 1000, 800])], mouse, {
        ...STRIPS,
        bottom: 750,
      }),
    ).toEqual([]);
  });

  it("knows the side of the sidebar", () => {
    const options = {
      isPhone: false,
      height: 800,
      sidebarWidth: 302,
      hostBottomInset: 0,
    };
    expect(getToolbarStrips(options)).toMatchObject({ left: 0, right: 302 });
    expect(getToolbarStrips({ ...options, isRTL: true })).toMatchObject({
      left: 302,
      right: 0,
    });
    const [placed] = layout([stack("a", [100, 100, 420, 400])], mouse, {
      ...STRIPS,
      left: 302,
    });
    // 118 px of it are free: enough for the button
    expect(placed.left).toBeGreaterThanOrEqual(302);
  });

  it("uses the part of the image that is between the toolbars", () => {
    const [placed] = layout([stack("a", [500, 500, 1400, 1200])], mouse, {
      ...STRIPS,
      right: 302,
    });
    expect(placed.right).toBe(VIEW.width - 302 - mouse.inset);
    expect(placed.bottom).toBe(VIEW.height - STRIPS.bottom - mouse.inset);
  });

  it.each([
    ["out of the view", [1100, 100, 1500, 400]],
    ["almost out of the view", [980, 100, 1500, 400]],
    ["behind a toolbar", [100, -300, 400, 80]],
    ["tiny", [100, 100, 140, 140]],
  ] as const)("shows no button on an image that is %s", (_, box) => {
    expect(layout([stack("a", box)])).toEqual([]);
  });

  it("leaves room for buttons on a phone in landscape", () => {
    const { top, bottom } = getToolbarStrips({
      isPhone: true,
      height: 340,
      sidebarWidth: 0,
      hostBottomInset: 0,
    });
    expect(340 - top - bottom).toBeGreaterThan(150);
    // the two rows of its toolbars
    expect(bottom).toBeGreaterThanOrEqual(90);
  });

  it("leaves room for the UI of the host at the bottom", () => {
    const options = { isPhone: false, height: 800, sidebarWidth: 0 };
    expect(getToolbarStrips({ ...options, hostBottomInset: 140 }).bottom).toBe(
      140,
    );
    // the toolbars stay clear when the host needs less
    expect(getToolbarStrips({ ...options, hostBottomInset: 10 }).bottom).toBe(
      64,
    );
  });
});
