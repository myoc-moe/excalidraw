import { vi } from "vitest";

import { arrayToMap } from "@excalidraw/common";

import { API } from "@excalidraw/excalidraw/tests/helpers/api";

import type { Radians } from "@excalidraw/math";

import {
  getPerfectElementSize,
  isElementCompletelyInViewport,
  isElementInViewport,
} from "../src/sizeHelpers";

const EPSILON_DIGITS = 3;
// Needed so that we can mock the value of constants which is done in
// below tests. In Jest this wasn't needed as global override was possible
// but vite doesn't allow that hence we need to mock
vi.mock(
  "@excalidraw/common",
  //@ts-ignore
  async (importOriginal) => {
    const module: any = await importOriginal();
    return { ...module };
  },
);
describe("getPerfectElementSize", () => {
  it("should return height:0 if `elementType` is line and locked angle is 0", () => {
    const { height, width } = getPerfectElementSize("line", 149, 10);
    expect(width).toBeCloseTo(149, EPSILON_DIGITS);
    expect(height).toBeCloseTo(0, EPSILON_DIGITS);
  });

  it("should return width:0 if `elementType` is line and locked angle is 90 deg (Math.PI/2)", () => {
    const { height, width } = getPerfectElementSize("line", 10, 140);
    expect(width).toBeCloseTo(0, EPSILON_DIGITS);
    expect(height).toBeCloseTo(140, EPSILON_DIGITS);
  });

  it("should return height:0 if `elementType` is arrow and locked angle is 0", () => {
    const { height, width } = getPerfectElementSize("arrow", 200, 20);
    expect(width).toBeCloseTo(200, EPSILON_DIGITS);
    expect(height).toBeCloseTo(0, EPSILON_DIGITS);
  });
  it("should return width:0 if `elementType` is arrow and locked angle is 90 deg (Math.PI/2)", () => {
    const { height, width } = getPerfectElementSize("arrow", 10, 100);
    expect(width).toBeCloseTo(0, EPSILON_DIGITS);
    expect(height).toBeCloseTo(100, EPSILON_DIGITS);
  });

  it("should return adjust height to be width * tan(locked angle)", () => {
    const { height, width } = getPerfectElementSize("arrow", 120, 185);
    expect(width).toBeCloseTo(120, EPSILON_DIGITS);
    expect(height).toBeCloseTo(207.846, EPSILON_DIGITS);
  });

  it("should return height equals to width if locked angle is 45 deg", () => {
    const { height, width } = getPerfectElementSize("arrow", 135, 145);
    expect(width).toBeCloseTo(135, EPSILON_DIGITS);
    expect(height).toBeCloseTo(135, EPSILON_DIGITS);
  });

  it("should return height:0 and width:0 when width and height are 0", () => {
    const { height, width } = getPerfectElementSize("arrow", 0, 0);
    expect(width).toBeCloseTo(0, EPSILON_DIGITS);
    expect(height).toBeCloseTo(0, EPSILON_DIGITS);
  });
});

describe.each([
  { horizontal: false, vertical: false },
  { horizontal: true, vertical: false },
  { horizontal: false, vertical: true },
  { horizontal: true, vertical: true },
])("MyOC regression: culling with the flip %o", (viewpointFlip) => {
  // the view shows the scene from (0, 0) to (400, 300)
  const view = {
    zoom: { value: 2 as any },
    offsetLeft: 30,
    offsetTop: 40,
    scrollX: 0,
    scrollY: 0,
    width: 800,
    height: 600,
    viewpointFlip,
    viewpointRotation: 0 as Radians,
  };
  const elementAt = (x: number, y: number) =>
    API.createElement({ type: "rectangle", x, y, width: 20, height: 20 });

  it("finds the elements in the full view", () => {
    const isInView = (x: number, y: number) => {
      const element = elementAt(x, y);
      return isElementInViewport(
        element,
        view.width,
        view.height,
        view,
        arrayToMap([element]),
      );
    };

    expect(isInView(10, 10)).toBe(true);
    expect(isInView(390, 290)).toBe(true);
    expect(isInView(-10, -10)).toBe(true);
    expect(isInView(-30, 10)).toBe(false);
    expect(isInView(410, 10)).toBe(false);
    expect(isInView(10, -30)).toBe(false);
    expect(isInView(10, 310)).toBe(false);
  });

  it("applies the padding to the sides of the screen", () => {
    const isCompletelyInView = (x: number, y: number) => {
      const element = elementAt(x, y);
      return isElementCompletelyInViewport(
        [element],
        view.width,
        view.height,
        view,
        arrayToMap([element]),
        // 100 scene units at the left, 50 at the top
        { left: 200, top: 100, right: 0, bottom: 0 },
      );
    };
    const { horizontal, vertical } = viewpointFlip;

    expect(isCompletelyInView(200, 150)).toBe(true);
    expect(isCompletelyInView(10, 150)).toBe(horizontal);
    expect(isCompletelyInView(370, 150)).toBe(!horizontal);
    expect(isCompletelyInView(200, 10)).toBe(vertical);
    expect(isCompletelyInView(200, 270)).toBe(!vertical);
  });

  it("finds nothing completely in view when the padding leaves no room", () => {
    const element = elementAt(190, 150);

    expect(
      isElementCompletelyInViewport(
        [element],
        view.width,
        view.height,
        view,
        arrayToMap([element]),
        { left: 600, top: 0, right: 600, bottom: 0 },
      ),
    ).toBe(false);
  });
});
