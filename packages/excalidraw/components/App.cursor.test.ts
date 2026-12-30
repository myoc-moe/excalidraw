import type { Radians } from "@excalidraw/math";

import { getViewpointAwareResizeCursor } from "./App.cursor";

describe("MyOC regression: resize cursors on a flipped viewpoint", () => {
  it.each([
    [false, false, "nwse-resize", "nwse-resize"],
    [true, false, "nwse-resize", "nesw-resize"],
    [false, true, "nesw-resize", "nwse-resize"],
    // both axes flipped is a rotation by 180°: diagonals keep their direction
    [true, true, "nwse-resize", "nwse-resize"],
    // straight resizes are symmetric
    [true, false, "ew-resize", "ew-resize"],
    [false, true, "ns-resize", "ns-resize"],
  ])(
    "horizontal=%s vertical=%s turns %s into %s",
    (horizontal, vertical, cursor, expected) => {
      expect(
        getViewpointAwareResizeCursor(cursor, {
          viewpointFlip: { horizontal, vertical },
          viewpointRotation: 0 as Radians,
        }),
      ).toBe(expected);
    },
  );
});

describe("MyOC regression: resize cursors in a turned view", () => {
  it.each([
    // turned clockwise by 45 degree steps
    [0, false, "ns", "nesw", "ew", "nwse"],
    [22, false, "ns", "nesw", "ew", "nwse"],
    [30, false, "nesw", "ew", "nwse", "ns"],
    [45, false, "nesw", "ew", "nwse", "ns"],
    [90, false, "ew", "nwse", "ns", "nesw"],
    [180, false, "ns", "nesw", "ew", "nwse"],
    [-45, false, "nwse", "ns", "nesw", "ew"],
    [-135, false, "nesw", "ew", "nwse", "ns"],
    // mirrored first, then turned
    [45, true, "nesw", "ns", "nwse", "ew"],
    [90, true, "ew", "nesw", "ns", "nwse"],
  ])(
    "at %s degrees, flipped: %s",
    (degrees, horizontal, ...[ns, nesw, ew, nwse]) => {
      const view = {
        viewpointFlip: { horizontal, vertical: false },
        viewpointRotation: ((degrees * Math.PI) / 180) as Radians,
      };
      const turn = (cursor: string) =>
        getViewpointAwareResizeCursor(`${cursor}-resize`, view);
      expect([turn("ns"), turn("nesw"), turn("ew"), turn("nwse")]).toEqual(
        [ns, nesw, ew, nwse].map((cursor) => `${cursor}-resize`),
      );
      expect(getViewpointAwareResizeCursor("grab", view)).toBe("grab");
    },
  );
});
