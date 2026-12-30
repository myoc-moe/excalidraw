import { Atlas, PAGE_SIZE } from "./atlas";
import { getZoomScale } from "./rasterTextures";
import { ViewMotion } from "./viewMotion";

import type { Place } from "./atlas";
import type { Box } from "./rasterTextures";

describe("Atlas", () => {
  const overlap = (a: Place, b: Place) =>
    a.page === b.page &&
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height;

  it("never gives a place twice, also after some were released", () => {
    const atlas = new Atlas();
    let places: Place[] = [];
    let seed = 1;
    const random = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let round = 0; round < 1500; round++) {
      if (places.length > 100 && random() < 0.5) {
        const index = Math.floor(random() * places.length);
        atlas.release(places[index]);
        places = places.filter((_, other) => other !== index);
      } else {
        const place = atlas.allocate(
          1 + Math.floor(random() * 400),
          1 + Math.floor(random() * 300),
        );
        expect(place.x + place.width).toBeLessThanOrEqual(PAGE_SIZE);
        expect(place.y + place.height).toBeLessThanOrEqual(PAGE_SIZE);
        expect(places.some((other) => overlap(other, place))).toBe(false);
        places.push(place);
      }
    }
  });

  it("tells when a page is empty", () => {
    const atlas = new Atlas();
    const a = atlas.allocate(100, 100);
    const b = atlas.allocate(100, 100);
    expect(atlas.release(a)).toBe(false);
    expect(atlas.release(b)).toBe(true);
  });
});

describe("getZoomScale", () => {
  const source = (size: number) => ({
    signature: "",
    box: [0, 0, size, size] as Box,
    draw: () => {},
  });

  it("has enough px for the zoom, and at most twice as many", () => {
    for (const scale of [0.1, 0.3, 0.5, 1, 1.3, 1.99]) {
      const zoomScale = getZoomScale(source(100), scale);
      expect(zoomScale).toBeGreaterThanOrEqual(scale * 0.99);
      expect(zoomScale).toBeLessThan(scale * 2.02);
    }
  });

  it("is the exact scale for an element that is too large for more", () => {
    expect(getZoomScale(source(3000), 1.3)).toBe(1.3);
  });
});

describe("ViewMotion", () => {
  const zoomAt = (x: number, y: number, zoom: number): Box => [
    x - (x * 1) / zoom,
    y - (y * 1) / zoom,
    x + (1000 - x) / zoom,
    y + (1000 - y) / zoom,
  ];

  it("finds the point that a zoom goes to, and looks closer around it", () => {
    const motion = new ViewMotion();
    [1, 1.1, 1.21, 1.33].forEach((zoom, index) =>
      motion.update(zoomAt(300, 700, zoom), zoom, index * 16),
    );
    expect(motion.getFocus()!.x).toBeCloseTo(300);
    expect(motion.getFocus()!.y).toBeCloseTo(700);
    const { bounds, px } = motion.getAhead()!;
    expect(px).toBeGreaterThan(1.33);
    expect(bounds[0]).toBeGreaterThan(zoomAt(300, 700, 1.33)[0]);
    expect(bounds[0]).toBeLessThan(300);
    expect(bounds[2]).toBeGreaterThan(300);
  });

  it("looks into the direction of a pan", () => {
    const motion = new ViewMotion();
    for (let step = 0; step < 6; step++) {
      motion.update([step * 20, 0, step * 20 + 100, 100], 1, step * 16);
    }
    const { bounds, px, steps } = motion.getAhead()!;
    expect(px).toBe(1);
    expect(bounds).toEqual([100, 0, 450, 100]);
    expect(steps[0]).toEqual([100, 0, 200, 100]);
    expect(steps[steps.length - 1]).toEqual([350, 0, 450, 100]);
  });

  it("expects nothing after a rest", () => {
    const motion = new ViewMotion();
    motion.update([0, 0, 100, 100], 1, 0);
    motion.update([20, 0, 120, 100], 1, 16);
    motion.update([25, 0, 125, 100], 1, 1000);
    expect(motion.getAhead()).toBe(null);
  });
});
