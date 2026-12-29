import { vi } from "vitest";

import {
  applyDarkModeFilter,
  sceneCoordsToViewportCoords,
  THEME,
  viewportCoordsToSceneCoords,
} from "@excalidraw/common";

import type { NonDeletedSceneElementsMap } from "@excalidraw/element/types";
import type { Radians } from "@excalidraw/math";

import { snapScrollToDevicePixels } from "../renderer/helpers";
import { Ground } from "../renderer/ground";
import { getViewBounds } from "../renderer/viewMatrix";
import * as staticSceneModule from "../renderer/staticScene";
import { Excalidraw } from "../index";

import {
  clampDotGridStrength,
  DEFAULT_DOT_GRID_COLORS,
  getDotGridCSS,
  resolveDotGridStyle,
} from "../renderer/dotGrid";

import { render, waitFor } from "./test-utils";

import type { StaticCanvasAppState, ViewpointFlip } from "../types";
import type {
  RenderableElementsMap,
  StaticCanvasRenderConfig,
} from "../scene/types";

// the App-level test reads the render config that the App passes
vi.mock("../renderer/staticScene", async (importOriginal) => {
  const actual = await importOriginal<typeof staticSceneModule>();
  return { ...actual, renderStaticScene: vi.fn(actual.renderStaticScene) };
});

const { renderLineGrid, renderStaticScene } = staticSceneModule;

// MyOC: the dots under the scene (CSS) and the line grid (a canvas)

const WIDTH = 240;
const HEIGHT = 120;

type Options = {
  zoom?: number;
  scale?: number;
  scrollX?: number;
  scrollY?: number;
  width?: number;
  height?: number;
  viewpointFlip?: ViewpointFlip;
  viewpointRotation?: Radians;
} & Partial<StaticCanvasRenderConfig>;

const createGround = ({
  zoom = 1,
  scale = 1,
  scrollX = 0,
  scrollY = 0,
  width = WIDTH,
  height = HEIGHT,
  viewpointFlip = { horizontal: false, vertical: false },
  viewpointRotation = 0 as Radians,
  ...overrides
}: Options) => ({
  scale,
  appState: {
    zoom: { value: zoom },
    scrollX,
    scrollY,
    gridSize: 20,
    gridStep: 5,
    viewpointFlip,
    viewpointRotation,
    width,
    height,
    offsetLeft: 0,
    offsetTop: 0,
  } as unknown as StaticCanvasAppState,
  renderConfig: {
    renderDotGrid: true,
    theme: THEME.LIGHT,
    ...overrides,
  } as StaticCanvasRenderConfig,
});

const getCSS = (options: Options = {}) => {
  const { appState, scale, renderConfig } = createGround(options);
  return getDotGridCSS(appState, scale, renderConfig, window);
};

const numbers = (text: string) => text.match(/-?[\d.]+(e-?\d+)?/g)!.map(Number);

/** the background images, the top one first */
const getLayers = (options?: Options) => {
  const css = getCSS(options)!;
  const [a, b, c, d, e, f] = numbers(css.transform);
  const images = css.backgroundImage.split(/, (?=radial)/);
  const positions = css.backgroundPosition.split(", ");
  const repeats = css.backgroundRepeat.split(", ");
  return css.backgroundSize.split(", ").map((size, i) => {
    const tile = parseFloat(size);
    const [left, top] = numbers(positions[i]);
    return {
      tile,
      image: images[i],
      isRepeated: repeats[i] === "repeat",
      /** a dot in CSS px from the top left of the view */
      dotAt: (column: number, row: number) => {
        const x = left + tile * (column + 0.5);
        const y = top + tile * (row + 0.5);
        return { x: a * x + c * y + e, y: b * x + d * y + f };
      },
      /** the size of a CSS px of the element on the screen */
      pixel: Math.hypot(a, b),
    };
  });
};

const views: [string, Options][] = [
  ["upright", {}],
  ["scrolled", { scrollX: 1234.5, scrollY: -987.6 }],
  ["far away", { scrollX: -1e6, scrollY: 1e6 }],
  ["zoomed out", { zoom: 0.43, scrollX: 5, scrollY: -7 }],
  ["on a dense screen", { zoom: 1.37, scale: 1.25 }],
  [
    "flipped",
    { scrollX: 7, viewpointFlip: { horizontal: true, vertical: false } },
  ],
  [
    "turned and flipped",
    {
      zoom: 1.5,
      scrollX: 7,
      scrollY: -13,
      viewpointFlip: { horizontal: false, vertical: true },
      viewpointRotation: 0.6 as Radians,
    },
  ],
];

describe("canvas dot grid", () => {
  describe.each(views)("in a view that is %s", (_, options) => {
    const { appState } = createGround(options);
    const toScene = ({ x, y }: { x: number; y: number }) =>
      viewportCoordsToSceneCoords({ clientX: x, clientY: y }, appState as any);

    it("has a dot each 20 units from scene 0,0, and a bold one each 100", () => {
      const [bold, regular] = getLayers(options);
      for (const [layer, step] of [
        [bold, 100],
        [regular, 20],
      ] as const) {
        const first = toScene(layer.dotAt(0, 0));
        const next = toScene(layer.dotAt(1, 1));
        for (const value of [first.x, first.y]) {
          expect(value / step).toBeCloseTo(Math.round(value / step), 4);
        }
        expect(next.x - first.x).toBeCloseTo(step, 4);
        expect(next.y - first.y).toBeCloseTo(step, 4);
      }
    });

    it("covers the whole view, and not much more", () => {
      const css = getCSS(options)!;
      const [a, b, , , e, f] = numbers(css.transform);
      const start = toScene({ x: e, y: f });
      const [minX, minY, maxX, maxY] = getViewBounds(appState);
      expect(parseFloat(css.width)).toBeLessThan(
        ((maxX - minX) * appState.zoom.value) / Math.hypot(a, b) + 68,
      );
      expect(parseFloat(css.height)).toBeLessThan(
        ((maxY - minY) * appState.zoom.value) / Math.hypot(a, b) + 68,
      );
      const unitsPerPixel = Math.hypot(a, b) / appState.zoom.value;
      for (const [x, y] of [
        [0, 0],
        [WIDTH, 0],
        [WIDTH, HEIGHT],
        [0, HEIGHT],
      ]) {
        const corner = toScene({ x, y });
        expect(corner.x).toBeGreaterThan(start.x);
        expect(corner.y).toBeGreaterThan(start.y);
        expect(corner.x - start.x).toBeLessThan(
          parseFloat(css.width) * unitsPerPixel,
        );
        expect(corner.y - start.y).toBeLessThan(
          parseFloat(css.height) * unitsPerPixel,
        );
      }
    });
  });

  describe.each([
    ["upright", {}],
    [
      "turned and flipped",
      {
        viewpointFlip: { horizontal: true, vertical: false },
        viewpointRotation: 0.6 as Radians,
      },
    ],
  ] as [string, Options][])(
    "at a high zoom in a view that is %s",
    (_, options) => {
      const view = { zoom: 5, scale: 3, scrollX: 5, scrollY: -7, ...options };
      const { appState } = createGround({ ...view, dotGridBoldEvery: 0 });

      it("has an image of its own size for each dot in the view", () => {
        const dots = getLayers({ ...view, dotGridBoldEvery: 0 });
        expect(dots.some(({ isRepeated }) => isRepeated)).toBe(false);
        // a dot has a radius of 1.2 px
        expect(Math.max(...dots.map(({ tile }) => tile))).toBeLessThan(6);

        const found = dots.map(({ dotAt }) => {
          const { x, y } = dotAt(0, 0);
          const scene = viewportCoordsToSceneCoords(
            { clientX: x, clientY: y },
            appState as any,
          );
          expect(scene.x / 20).toBeCloseTo(Math.round(scene.x / 20), 4);
          expect(scene.y / 20).toBeCloseTo(Math.round(scene.y / 20), 4);
          return `${Math.round(scene.x / 20)},${Math.round(scene.y / 20)}`;
        });
        expect(new Set(found).size).toBe(found.length);

        for (let column = -5; column <= 5; column++) {
          for (let row = -5; row <= 5; row++) {
            const { x, y } = sceneCoordsToViewportCoords(
              { sceneX: column * 20, sceneY: row * 20 },
              appState as any,
            );
            if (x >= 0 && y >= 0 && x <= WIDTH && y <= HEIGHT) {
              expect(found).toContain(`${column},${row}`);
            }
          }
        }
      });
    },
  );

  it("has separate bold dots over repeated regular dots", () => {
    // tiles of 300 and 60 device px
    const options = { zoom: 1, scale: 3, scrollX: 5, scrollY: -7 };
    const layers = getLayers(options);
    const bold = layers.slice(0, -1);
    expect(layers[layers.length - 1].isRepeated).toBe(true);
    expect(bold.every(({ isRepeated }) => !isRepeated)).toBe(true);
    // scene 0, 100 and 200 across, 100 down
    expect(
      bold.map(({ dotAt }) => {
        const { x, y } = dotAt(0, 0);
        return [Math.round(x), Math.round(y)];
      }),
    ).toEqual([
      [5, 93],
      [105, 93],
      [205, 93],
    ]);
  });

  it("starts at whole device pixels, which no browser softens", () => {
    for (const scale of [1, 1.25, 2, 3]) {
      for (const zoom of [0.31, 1.37, 2.6]) {
        const css = getCSS({ scale, zoom, scrollX: 12.3, scrollY: -45.6 })!;
        const sizes = css.backgroundSize.split(", ").map(parseFloat);
        css.backgroundPosition.split(", ").forEach((position, i) => {
          if (css.backgroundRepeat.split(", ")[i] === "repeat") {
            for (const offset of numbers(position)) {
              const dot = (offset + sizes[i] / 2) * scale;
              expect(dot).toBeCloseTo(Math.round(dot), 5);
            }
          }
        });
      }
    }
  });

  it.each([
    [0, 1.3],
    [0.35, 1.3],
    [Math.PI / 2, 1.25],
    [Math.PI / 2, 0.7],
  ])(
    "changes only the transform on most steps of a pan: %s rad, zoom %s",
    (angle, zoom) => {
      const viewpointRotation = angle as Radians;
      const steps = Array.from({ length: 128 }, (_, i) =>
        getCSS({
          zoom,
          scale: 2,
          scrollX: i / zoom,
          viewpointRotation,
          width: 1180,
          height: 628,
        }),
      );
      const paints = steps.filter((css, i) => {
        const { transform: _, ...rest } = css!;
        const { transform: __, ...previous } = steps[Math.max(0, i - 1)]!;
        return JSON.stringify(rest) !== JSON.stringify(previous);
      });
      expect(paints.length).toBeLessThanOrEqual(8);
    },
  );

  it("MyOC regression: has its own layer only in a view that is turned by no right angle", () => {
    const layerAt = (degrees: number) =>
      getCSS({ viewpointRotation: ((degrees * Math.PI) / 180) as Radians })!
        .willChange;
    expect([0, 90, 180].map(layerAt)).toEqual(["", "", ""]);
    expect([5, 20, -45].map(layerAt)).toEqual(Array(3).fill("transform"));
  });

  it("never repeats a tile of more than 256 device px", () => {
    for (const scale of [1, 3]) {
      for (const zoom of [0.5, 1, 4, 13, 30]) {
        for (const { tile, isRepeated } of getLayers({ zoom, scale })) {
          expect(isRepeated ? tile * scale : 0).toBeLessThanOrEqual(256);
        }
      }
    }
  });

  it("has tiles of whole device pixels, which no browser rounds", () => {
    for (const scale of [1, 1.25, 2, 3]) {
      for (const zoom of [0.31, 0.73, 1.37, 2.6]) {
        for (const { tile } of getLayers({ scale, zoom }).filter(
          ({ isRepeated }) => isRepeated,
        )) {
          expect(tile * scale).toBeCloseTo(Math.round(tile * scale), 6);
        }
      }
    }
  });

  it("keeps the size of the dots on the screen at each zoom", () => {
    for (const zoom of [0.4, 1, 1.37, 12]) {
      const layers = getLayers({ zoom });
      const [bold, regular] = [layers[0], layers[layers.length - 1]];
      for (const [{ image, pixel }, radius] of [
        [bold, 1.5],
        [regular, 1.2],
      ] as const) {
        const [inner, outer] = image.match(/[\d.]+(?=px)/g)!.map(Number);
        expect(((inner + outer) / 2) * pixel).toBeCloseTo(radius);
      }
    }
  });

  it("keeps only the bold dots when zoomed far out, and then none", () => {
    // 20 x 0.3 = 6 px still shows
    expect(getLayers({ zoom: 0.3 })).toHaveLength(2);
    expect(getLayers({ zoom: 0.29 })).toHaveLength(1);
    // 100 x 0.05 = 5 px
    expect(getCSS({ zoom: 0.05 })).toBeNull();
  });

  it("uses the colors of the theme", () => {
    for (const theme of [THEME.LIGHT, THEME.DARK]) {
      const [bold, regular] = getLayers({ theme });
      expect(bold.image).toContain(DEFAULT_DOT_GRID_COLORS[theme].boldColor);
      expect(regular.image).toContain(DEFAULT_DOT_GRID_COLORS[theme].color);
    }
  });

  it("uses the style of the host", () => {
    const [bold, regular] = getLayers({
      dotGridSpacing: 16,
      dotGridBoldEvery: 4,
      dotGridRadius: 2,
      dotGridBoldRadius: 3,
      dotGridColor: "#ff0000",
      dotGridBoldColor: "#00ff00",
    });
    expect([regular.tile, bold.tile]).toEqual([16, 64]);
    expect(regular.image).toBe(
      "radial-gradient(circle, #ff0000 1.5px, transparent 2.5px)",
    );
    expect(bold.image).toBe(
      "radial-gradient(circle, #00ff00 2.5px, transparent 3.5px)",
    );
  });

  it("has one layer for `boldEvery: 0`", () => {
    expect(getLayers({ dotGridBoldEvery: 0 })).toHaveLength(1);
  });

  it("uses the default values for invalid style numbers", () => {
    const [bold, regular] = getLayers({
      dotGridSpacing: -4,
      dotGridBoldEvery: NaN,
    });
    expect([regular.tile, bold.tile]).toEqual([20, 100]);
  });

  it("multiplies the alpha of the dots by the strength", () => {
    expect(getCSS()!.opacity).toBe("1");
    expect(getCSS({ dotGridStrength: 0.5 })!.opacity).toBe("0.5");
    expect(getCSS({ dotGridStrength: 0 })).toBeNull();
  });

  it("uses the color of the theme for a color that is not valid", () => {
    vi.stubGlobal("CSS", {
      supports: (_: string, value: string) => value !== "no color",
    });
    const [bold, regular] = getLayers({
      dotGridColor: "no color",
      dotGridBoldColor: "red",
    });
    vi.unstubAllGlobals();
    expect(bold.image).toContain("red");
    expect(regular.image).toContain(DEFAULT_DOT_GRID_COLORS.light.color);
  });

  it("clamps the strength to 0-1", () => {
    expect(clampDotGridStrength(-3)).toBe(0);
    expect(clampDotGridStrength(5)).toBe(1);
    expect(clampDotGridStrength(0.3)).toBe(0.3);
    expect(clampDotGridStrength(undefined)).toBe(1);
    expect(clampDotGridStrength(NaN)).toBe(1);
  });
});

describe("ground", () => {
  const update = (
    ground: Ground,
    options: Options = {},
    background?: string,
  ) => {
    const config = createGround(options);
    ground.update(
      {
        ...config,
        appState: {
          ...config.appState,
          theme: options.theme ?? THEME.LIGHT,
          viewBackgroundColor: background ?? "#ffffff",
        } as StaticCanvasAppState,
      },
      config.scale,
    );
  };
  const getDots = ({ element }: Ground) => element.children[0] as HTMLElement;

  it("has no canvas while the dots show", () => {
    const ground = new Ground(document);
    update(ground);
    expect(getDots(ground).hidden).toBe(false);
    expect(ground.element.querySelector("canvas")).toBeNull();
  });

  it("has a canvas, and no dots, only while the line grid shows", () => {
    const ground = new Ground(document);
    update(ground, { renderGrid: true, scale: 2 });
    const canvas = ground.element.querySelector("canvas")!;
    expect([canvas.width, canvas.height]).toEqual([WIDTH * 2, HEIGHT * 2]);
    expect(getDots(ground).hidden).toBe(true);

    update(ground);
    expect(canvas.width).toBe(0);
    expect(ground.element.querySelector("canvas")).toBeNull();
    expect(getDots(ground).hidden).toBe(false);
  });

  it("shows no dots when they are off", () => {
    const ground = new Ground(document);
    update(ground, { renderDotGrid: false });
    expect(getDots(ground).hidden).toBe(true);
  });

  it("shows the background color, and white for one that is not valid", () => {
    const ground = new Ground(document);
    const { style } = ground.element;
    update(ground, {}, "#123456");
    expect(style.backgroundColor).toBe("rgb(18, 52, 86)");
    update(ground, {}, "transparent");
    expect(style.backgroundColor).toBe("transparent");
    update(ground, {}, "0000");
    expect(style.backgroundColor).toMatch(/^(#ffffff|rgb\(255, 255, 255\))$/);
  });

  it("turns the background color around in the dark theme", () => {
    const ground = new Ground(document);
    update(ground, { theme: THEME.DARK }, "#ffffff");
    const expected = document.createElement("div");
    expected.style.backgroundColor = applyDarkModeFilter("#ffffff");
    expect(ground.element.style.backgroundColor).toBe(
      expected.style.backgroundColor,
    );
    expect(expected.style.backgroundColor).not.toBe("rgb(255, 255, 255)");
  });

  it("gives the background color, and the line grid at the point", () => {
    const ground = new Ground(document);
    const context = document.createElement("canvas").getContext("2d")!;
    const fills: unknown[] = [];
    vi.spyOn(context, "fillRect").mockImplementation(() => {
      fills.push(context.fillStyle);
    });
    const drawImage = vi.spyOn(context, "drawImage");

    update(ground, {}, "#123456");
    ground.drawColorAt(context, 30, 40);
    expect(fills).toEqual(["#123456"]);
    expect(drawImage).not.toHaveBeenCalled();

    update(ground, { renderGrid: true, scale: 2 }, "#123456");
    ground.drawColorAt(context, 30, 40);
    expect(fills).toEqual(["#123456", "#123456"]);
    expect(drawImage).toHaveBeenCalledWith(
      ground.element.querySelector("canvas"),
      ...[60, 80, 1, 1],
      ...[0, 0, 1, 1],
    );
  });
});

describe("line grid", () => {
  const drawLines = (options: Options) => {
    const config = createGround(options);
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const context = canvas.getContext("2d")!;
    const moveTo = vi.spyOn(context, "moveTo");
    const lineTo = vi.spyOn(context, "lineTo");
    renderLineGrid({
      ...config,
      canvas,
      appState: snapScrollToDevicePixels(config.appState, 1),
    });
    return moveTo.mock.calls.map(([x1, y1], i) => {
      const [x2, y2] = lineTo.mock.calls[i];
      return { x1, y1, x2, y2 };
    });
  };

  it.each([0, 30, 90])(
    "moves with the scroll in a view at %s degrees, on the pixel grid only at a right angle",
    (degrees) => {
      const lines = drawLines({
        scrollX: 7.3,
        scrollY: -13.4,
        viewpointRotation: ((degrees * Math.PI) / 180) as Radians,
      });
      const modulo = (value: number) => ((value % 20) + 20) % 20;
      // the scroll is on whole pixels at a right angle, and a line covers one
      const [expectedX, expectedY] = degrees === 30 ? [7.3, 6.6] : [7.5, 7.5];
      for (const { x1, y1, x2 } of lines) {
        if (x1 === x2) {
          expect(modulo(x1)).toBeCloseTo(expectedX);
        } else {
          expect(modulo(y1)).toBeCloseTo(expectedY);
        }
      }
      expect(lines.length).toBeGreaterThan(0);
    },
  );

  it.each([30, 90, -135])(
    "reaches each corner of a view turned by %s degrees",
    (degrees) => {
      const view = {
        viewpointFlip: { horizontal: true, vertical: false },
        viewpointRotation: ((degrees * Math.PI) / 180) as Radians,
      };
      const lines = drawLines({ scrollX: 7, scrollY: -13, ...view });
      const vertical = lines.filter((line) => line.x1 === line.x2);
      const horizontal = lines.filter((line) => line.y1 === line.y2);
      // the lines are drawn from the scroll, not from scene 0,0
      const { appState } = createGround(view);
      for (const [clientX, clientY] of [
        [0, 0],
        [WIDTH, 0],
        [WIDTH, HEIGHT],
        [0, HEIGHT],
      ]) {
        const { x, y } = viewportCoordsToSceneCoords(
          { clientX, clientY },
          appState as any,
        );
        // less than a cell (20) from the corner to the outer lines
        expect(x).toBeGreaterThan(Math.min(...vertical.map((l) => l.x1)) - 20);
        expect(x).toBeLessThan(Math.max(...vertical.map((l) => l.x1)) + 20);
        expect(y).toBeGreaterThan(
          Math.min(...horizontal.map((l) => l.y1)) - 20,
        );
        expect(y).toBeLessThan(Math.max(...horizontal.map((l) => l.y1)) + 20);
        expect(vertical.every((line) => line.y1 <= y && line.y2 >= y)).toBe(
          true,
        );
        expect(horizontal.every((line) => line.x1 <= x && line.x2 >= x)).toBe(
          true,
        );
      }
    },
  );
});

describe("export", () => {
  const drawExport = (options: Options) => {
    const config = createGround(options);
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const context = canvas.getContext("2d")!;
    const moveTo = vi.spyOn(context, "moveTo");
    renderStaticScene({
      ...config,
      canvas,
      rc: {} as any,
      elementsMap: new Map() as unknown as RenderableElementsMap,
      allElementsMap: new Map() as unknown as NonDeletedSceneElementsMap,
      visibleElements: [],
      renderConfig: { ...config.renderConfig, isExporting: true },
    });
    return { context, moveTo };
  };

  it("has no grid, and is upright", () => {
    const { context, moveTo } = drawExport({
      renderGrid: true,
      viewpointRotation: 0.5 as Radians,
      viewpointFlip: { horizontal: true, vertical: false },
    });
    expect(moveTo).not.toHaveBeenCalled();
    // the transform that the scene was drawn with
    const { a, b, c, d } = context.getTransform();
    expect([a, b, c, d]).toEqual([1, 0, 0, 1]);
  });
});

describe("resolveDotGridStyle", () => {
  it("returns a style object as is, and an empty style for none", () => {
    expect(resolveDotGridStyle({ spacing: 16 }, THEME.DARK)).toEqual({
      spacing: 16,
    });
    expect(resolveDotGridStyle(undefined, THEME.DARK)).toEqual({});
  });

  it("calls a style function with the theme", () => {
    const style = vi.fn((theme: string) => ({
      color: theme === THEME.DARK ? "white" : "black",
    }));
    expect(resolveDotGridStyle(style, THEME.LIGHT)).toEqual({
      color: "black",
    });
    expect(resolveDotGridStyle(style, THEME.DARK)).toEqual({
      color: "white",
    });
  });
});

describe("<Excalidraw dotGrid />", () => {
  const lastRenderConfig = () => {
    const calls = vi.mocked(renderStaticScene).mock.calls;
    return calls[calls.length - 1][0].renderConfig;
  };

  beforeEach(() => {
    vi.mocked(renderStaticScene).mockClear();
  });

  it("sets renderDotGrid on by default and with a strength", async () => {
    await render(<Excalidraw dotGrid={{ strength: 0.7 }} />);
    await waitFor(() => expect(renderStaticScene).toHaveBeenCalled());
    expect(lastRenderConfig().renderDotGrid).toBe(true);
    expect(lastRenderConfig().dotGridStrength).toBe(0.7);
  });

  it("sets renderDotGrid off for `enabled: false`", async () => {
    await render(<Excalidraw dotGrid={{ enabled: false }} />);
    await waitFor(() => expect(renderStaticScene).toHaveBeenCalled());
    expect(lastRenderConfig().renderDotGrid).toBe(false);
  });

  it("updates the render config when the dotGrid prop changes", async () => {
    const { rerender } = await render(
      <Excalidraw dotGrid={{ strength: 0.3 }} />,
    );
    await waitFor(() => expect(lastRenderConfig().dotGridStrength).toBe(0.3));

    rerender(<Excalidraw dotGrid={{ strength: 0.8 }} />);
    await waitFor(() => expect(lastRenderConfig().dotGridStrength).toBe(0.8));

    rerender(<Excalidraw dotGrid={{ enabled: false, strength: 0.8 }} />);
    await waitFor(() => expect(lastRenderConfig().renderDotGrid).toBe(false));
  });

  it("does not render again for a new dotGrid object with the same values", async () => {
    const { rerender } = await render(
      <Excalidraw dotGrid={{ strength: 0.3 }} />,
    );
    await waitFor(() => expect(renderStaticScene).toHaveBeenCalled());
    // let the mount renders settle
    await new Promise((resolve) => setTimeout(resolve, 50));
    const callsBefore = vi.mocked(renderStaticScene).mock.calls.length;

    rerender(<Excalidraw dotGrid={{ strength: 0.3 }} />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(vi.mocked(renderStaticScene).mock.calls.length).toBe(callsBefore);
  });

  it("passes a style object to the render config", async () => {
    await render(
      <Excalidraw
        dotGrid={{ style: { spacing: 16, boldEvery: 0, color: "red" } }}
      />,
    );
    await waitFor(() => expect(renderStaticScene).toHaveBeenCalled());
    expect(lastRenderConfig()).toMatchObject({
      dotGridSpacing: 16,
      dotGridBoldEvery: 0,
      // a style color wins over the CSS var
      dotGridColor: "red",
    });
  });

  it("calls a style function with the theme", async () => {
    const style = vi.fn((theme: string) => ({
      boldColor: theme === THEME.DARK ? "white" : "black",
    }));
    const { rerender } = await render(
      <Excalidraw theme={THEME.LIGHT} dotGrid={{ style }} />,
    );
    await waitFor(() =>
      expect(lastRenderConfig().dotGridBoldColor).toBe("black"),
    );
    rerender(<Excalidraw theme={THEME.DARK} dotGrid={{ style }} />);
    await waitFor(() =>
      expect(lastRenderConfig().dotGridBoldColor).toBe("white"),
    );
    expect(style).toHaveBeenCalledWith(THEME.DARK);
  });

  it("does not render again for a new style object with the same values", async () => {
    const { rerender } = await render(
      <Excalidraw dotGrid={{ style: { spacing: 16 } }} />,
    );
    await waitFor(() => expect(renderStaticScene).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve, 50));
    const callsBefore = vi.mocked(renderStaticScene).mock.calls.length;

    rerender(<Excalidraw dotGrid={{ style: { spacing: 16 } }} />);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(vi.mocked(renderStaticScene).mock.calls.length).toBe(callsBefore);
  });

  it("sets renderDotGrid off while the line grid shows", async () => {
    await render(<Excalidraw gridModeEnabled={true} />);
    await waitFor(() => expect(renderStaticScene).toHaveBeenCalled());
    expect(lastRenderConfig().renderGrid).toBe(true);
    expect(lastRenderConfig().renderDotGrid).toBe(false);
  });
});
