import {
  IMAGE_BUTTON_GAP,
  IMAGE_BUTTON_INSET,
  IMAGE_BUTTON_SIZE,
  getImageButtonMaxWidth,
  layoutImageButtons as layoutBetweenToolbars,
} from "../components/imageButtonsLayout";

import type { ImageButtonStack } from "../components/imageButtonsLayout";

const VIEW = { width: 1000, height: 800 };
const STRIPS = { top: 64, bottom: 50 };

const layoutImageButtons = (stacks: ImageButtonStack[], view: typeof VIEW) =>
  layoutBetweenToolbars(stacks, view, STRIPS);

const stack = (
  id: string,
  [left, top, right, bottom]: [number, number, number, number],
  labels: string[] = ["6.2 MB"],
): ImageButtonStack => ({ id, left, top, right, bottom, labels });

const rectsOf = (stacks: ImageButtonStack[]) =>
  layoutImageButtons(stacks, VIEW).map(({ id, right, bottom, compact }) => {
    const { labels } = stacks.find((other) => other.id === id)!;
    const width = Math.max(
      ...labels.map((label) => getImageButtonMaxWidth(label, compact)),
    );
    const height =
      labels.length * (IMAGE_BUTTON_SIZE + IMAGE_BUTTON_GAP) - IMAGE_BUTTON_GAP;
    return { id, left: right - width, right, top: bottom - height, bottom };
  });

const expectNoOverlap = (rects: ReturnType<typeof rectsOf>) => {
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
    expect(
      layoutImageButtons([stack("a", [100, 100, 500, 400])], VIEW),
    ).toEqual([
      {
        id: "a",
        right: 500 - IMAGE_BUTTON_INSET,
        bottom: 400 - IMAGE_BUTTON_INSET,
        compact: false,
      },
    ]);
  });

  it("keeps the corner of the front image and moves the buttons behind it up", () => {
    const [front, back] = layoutImageButtons(
      [stack("back", [100, 100, 500, 400]), stack("front", [90, 90, 500, 400])],
      VIEW,
    );
    expect(front.id).toBe("front");
    expect(front.bottom).toBe(400 - IMAGE_BUTTON_INSET);
    expect(back.bottom).toBe(
      front.bottom - IMAGE_BUTTON_SIZE - IMAGE_BUTTON_GAP,
    );
  });

  it("never lets buttons cover each other", () => {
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
    const rects = rectsOf(stacks);
    expect(rects.length).toBeGreaterThan(10);
    expectNoOverlap(rects);
    for (const { top } of rects) {
      expect(top).toBeGreaterThanOrEqual(STRIPS.top);
    }
  });

  it("shows only icons on an image that is too narrow for the label", () => {
    const [placed] = layoutImageButtons(
      [stack("a", [100, 100, 180, 400])],
      VIEW,
    );
    expect(placed.compact).toBe(true);
  });

  it("uses the part of the image that is between the toolbars", () => {
    const [placed] = layoutImageButtons(
      [stack("a", [700, 500, 1400, 1200])],
      VIEW,
    );
    expect(placed.right).toBe(VIEW.width - IMAGE_BUTTON_INSET);
    expect(placed.bottom).toBe(
      VIEW.height - STRIPS.bottom - IMAGE_BUTTON_INSET,
    );
  });

  it.each([
    ["out of the view", [1100, 100, 1500, 400]],
    ["almost out of the view", [980, 100, 1500, 400]],
    ["behind a toolbar", [100, -300, 400, 80]],
    ["tiny", [100, 100, 140, 140]],
  ] as const)("shows no button on an image that is %s", (_, box) => {
    expect(layoutImageButtons([stack("a", [...box])], VIEW)).toEqual([]);
  });
});
