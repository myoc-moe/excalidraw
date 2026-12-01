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
        getViewpointAwareResizeCursor(cursor, { horizontal, vertical }),
      ).toBe(expected);
    },
  );
});
