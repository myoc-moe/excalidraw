import { sceneCoordsToViewportCoords } from "@excalidraw/common";

import type { Radians } from "@excalidraw/math";

import { applyViewTransform } from "./viewpoint";

const FLIPS = [
  { horizontal: false, vertical: false },
  { horizontal: true, vertical: false },
  { horizontal: false, vertical: true },
  { horizontal: true, vertical: true },
];

const getContextTransform = (
  view: Parameters<typeof applyViewTransform>[1],
  scale = 1,
) => {
  const context = document.createElement("canvas").getContext("2d")!;
  context.setTransform(scale, 0, 0, scale, 0, 0);
  applyViewTransform(context, view);
  return context.getTransform();
};

describe("MyOC regression: viewpoint canvas transform", () => {
  it("applies both reflections around the viewport center after zoom", () => {
    const { a, b, c, d, e, f } = getContextTransform({
      width: 800,
      height: 600,
      zoom: { value: 2 as any },
      viewpointFlip: { horizontal: true, vertical: true },
      viewpointRotation: 0 as Radians,
    });

    // x -> 800 - 2x, y -> 600 - 2y
    // (`+ 0` makes -0 a 0)
    expect([a, b + 0, c + 0, d, e, f]).toEqual([-2, 0, 0, -2, 800, 600]);
  });

  describe.each([0, 30, 90, 180, -135])("at %s degrees", (degrees) => {
    it.each(FLIPS)(
      "draws a scene point where the coordinate helpers put it, with the flip %o",
      (viewpointFlip) => {
        const view = {
          width: 800,
          height: 600,
          zoom: { value: 2 as any },
          viewpointFlip,
          viewpointRotation: ((degrees * Math.PI) / 180) as Radians,
        };
        const { a, b, c, d, e, f } = getContextTransform(view);

        for (const [x, y] of [
          [0, 0],
          [130, 45],
          [-70, 210],
        ]) {
          const expected = sceneCoordsToViewportCoords(
            { sceneX: x, sceneY: y },
            { ...view, scrollX: 0, scrollY: 0, offsetLeft: 0, offsetTop: 0 },
          );
          expect(a * x + c * y + e).toBeCloseTo(expected.x);
          expect(b * x + d * y + f).toBeCloseTo(expected.y);
        }
      },
    );
  });

  it("keeps the origin on whole device pixels after a quarter turn", () => {
    // the exact origin is at (width + height) / 2, a half pixel here
    const { e, f } = getContextTransform({
      width: 801,
      height: 600,
      zoom: { value: 1 as any },
      viewpointFlip: { horizontal: false, vertical: false },
      viewpointRotation: (Math.PI / 2) as Radians,
    });

    expect([e, f]).toEqual([Math.round(e), Math.round(f)]);
    const scaled = getContextTransform(
      {
        width: 801,
        height: 600,
        zoom: { value: 1 as any },
        viewpointFlip: { horizontal: false, vertical: false },
        viewpointRotation: (Math.PI / 2) as Radians,
      },
      1.5,
    );
    // 700.5 * 1.5 = 1050.75
    expect(scaled.e).toBe(1051);
    expect(Math.abs(e - 700.5)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(f - -100.5)).toBeLessThanOrEqual(0.5);
  });
});
