import { vi } from "vitest";

import { THEME, viewportCoordsToSceneCoords } from "@excalidraw/common";
import { newElement } from "@excalidraw/element";

import type { NonDeletedSceneElementsMap } from "@excalidraw/element/types";
import type { Radians } from "@excalidraw/math";

import { snapScrollToDevicePixels } from "../renderer/helpers";
import * as staticSceneModule from "../renderer/staticScene";
import { exportScene } from "../scene/export";
import { Excalidraw } from "../index";

import {
  clampDotGridStrength,
  DEFAULT_DOT_GRID_COLORS,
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

const { renderGround, renderStaticScene } = staticSceneModule;

// MyOC: the canvas dot grid of the static scene. The tests use a mock
// context. Each layer of dots (regular, then bold every 5th step) is one
// `CanvasPattern` that fills the viewport once. Most tests turn the bold
// layer off (`dotGridBoldEvery: 0`) to look at one layer.

/** the canvas size in css px: it does not change with the zoom */
const WIDTH = 240;
const HEIGHT = 120;

const render2d = (
  opts: {
    zoom?: number;
    scale?: number;
    scrollX?: number;
    scrollY?: number;
    viewpointFlip?: ViewpointFlip;
    viewpointRotation?: Radians;
  } & Partial<StaticCanvasRenderConfig> = {},
) => {
  const scale = opts.scale ?? 1;
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH * scale;
  canvas.height = HEIGHT * scale;
  const context = canvas.getContext("2d")!;
  const createPattern = vi.spyOn(context, "createPattern");
  const fillRect = vi.spyOn(context, "fillRect");
  const arc = vi.spyOn(context, "arc");
  const moveTo = vi.spyOn(context, "moveTo");
  const lineTo = vi.spyOn(context, "lineTo");
  const transforms: DOMMatrix2DInit[] = [];
  const alphas: number[] = [];
  const fillStyles: unknown[] = [];
  // the flip and the zoom are on the context when the dots are drawn
  const rectTransforms: DOMMatrix[] = [];
  fillRect.mockImplementation(() => {
    rectTransforms.push(context.getTransform());
    fillStyles.push(context.fillStyle);
    alphas.push(context.globalAlpha);
  });
  createPattern.mockImplementation((...args) => {
    const pattern = CanvasRenderingContext2D.prototype.createPattern.apply(
      context,
      args as never,
    )!;
    const setTransform = pattern.setTransform.bind(pattern);
    pattern.setTransform = (matrix?: DOMMatrix2DInit) => {
      transforms.push(matrix!);
      setTransform(matrix);
    };
    return pattern;
  });

  const {
    zoom,
    scale: _scale,
    scrollX,
    scrollY,
    viewpointFlip,
    viewpointRotation,
    ...renderConfigOverrides
  } = opts;
  // an export draws the scene on one canvas, with nothing below it
  const draw = renderConfigOverrides.isExporting
    ? renderStaticScene
    : renderGround;
  draw({
    canvas,
    rc: {} as any,
    scale,
    elementsMap: new Map() as unknown as RenderableElementsMap,
    allElementsMap: new Map() as unknown as NonDeletedSceneElementsMap,
    visibleElements: [],
    // as the editor does for both canvases
    appState: snapScrollToDevicePixels(
      {
        zoom: { value: zoom ?? 1 },
        scrollX: scrollX ?? 0,
        scrollY: scrollY ?? 0,
        gridSize: 20,
        gridStep: 5,
        theme: THEME.LIGHT,
        viewBackgroundColor: "#ffffff",
        shouldCacheIgnoreZoom: false,
        viewpointFlip: viewpointFlip ?? { horizontal: false, vertical: false },
        viewpointRotation: viewpointRotation ?? 0,
        frameRendering: {
          enabled: true,
          outline: true,
          name: true,
          clip: true,
        },
        selectedElementIds: {},
        hoveredElementIds: {},
        width: WIDTH,
        height: HEIGHT,
      } as unknown as StaticCanvasAppState,
      scale,
    ),
    renderConfig: {
      canvasBackgroundColor: "#ffffff",
      imageCache: new Map(),
      renderGrid: false,
      isExporting: false,
      embedsValidationStatus: new Map(),
      elementsPendingErasure: new Set(),
      pendingFlowchartNodes: null,
      theme: THEME.LIGHT,
      // one layer of dots 12 units apart, unless a test sets the style
      dotGridSpacing: 12,
      dotGridBoldEvery: 0,
      ...renderConfigOverrides,
    } as StaticCanvasRenderConfig,
  });

  /** the fills of the dots (the background fill is `fillRect` too, but the
   * dots are the ones with a pattern) */
  const dotFills = fillRect.mock.calls.filter(
    (_, i) => typeof fillStyles[i] === "object",
  );
  const dotAlphas = alphas.filter((_, i) => typeof fillStyles[i] === "object");
  return {
    context,
    createPattern,
    fillRect,
    arc,
    moveTo,
    lineTo,
    transforms,
    alphas: dotAlphas,
    rectTransforms,
    dotFills,
  };
};

describe("canvas dot grid", () => {
  it("draws the dots when enabled and the line grid is off", () => {
    const { createPattern, dotFills } = render2d({ renderDotGrid: true });
    expect(createPattern).toHaveBeenCalledTimes(1);
    expect(dotFills).toHaveLength(1);
  });

  it("draws no dots by default", () => {
    expect(render2d().createPattern).not.toHaveBeenCalled();
  });

  it("draws no dots while the line grid shows", () => {
    expect(
      render2d({ renderDotGrid: true, renderGrid: true }).createPattern,
    ).not.toHaveBeenCalled();
  });

  it("draws no dots when the dot grid is off", () => {
    expect(
      render2d({ renderDotGrid: false }).createPattern,
    ).not.toHaveBeenCalled();
  });

  it("draws no dots when exporting, even with the dot grid on", () => {
    // `renderStaticScene` has no grid at all: this keeps it out
    expect(
      render2d({ renderDotGrid: true, isExporting: true }).createPattern,
    ).not.toHaveBeenCalled();
  });

  it("draws no dots in an export", async () => {
    const createPattern = vi.spyOn(
      CanvasRenderingContext2D.prototype,
      "createPattern",
    );
    const canvas = await exportScene({
      type: "canvas",
      data: {
        elements: [
          newElement({
            type: "rectangle",
            x: 0,
            y: 0,
            width: 100,
            height: 100,
          }),
        ],
      },
      config: { canvasBackgroundColor: "#ffffff" },
    });
    expect(canvas.width).toBeGreaterThan(0);
    expect(createPattern).not.toHaveBeenCalled();
    createPattern.mockRestore();
  });

  it("draws no dots when 12 x zoom is below 6", () => {
    expect(
      render2d({ renderDotGrid: true, zoom: 0.49 }).createPattern,
    ).not.toHaveBeenCalled();
    expect(
      render2d({ renderDotGrid: true, zoom: 0.5 }).createPattern,
    ).toHaveBeenCalledTimes(1);
  });

  it("does not draw one arc for each dot", () => {
    // the one dot is in the tile: the scene context gets no arc
    expect(render2d({ renderDotGrid: true }).arc).not.toHaveBeenCalled();
  });

  it("draws one path of arcs, not a large tile, at a high zoom", () => {
    // 12 x 30 = 360 device px is above the 256 px tile limit. The viewport is
    // 8x4 zoomed units, so only the dot at 0,0 is in it
    const { createPattern, arc } = render2d({
      renderDotGrid: true,
      zoom: 30,
    });
    expect(createPattern).not.toHaveBeenCalled();
    expect(arc).toHaveBeenCalledTimes(1);
    // the default radius is 1.2 screen px
    expect(arc.mock.calls[0]).toEqual([0, 0, 1.2 / 30, 0, Math.PI * 2]);
  });

  it("aligns the arcs to scene 0,0 at a high zoom with a scroll", () => {
    const { arc } = render2d({
      renderDotGrid: true,
      zoom: 30,
      scrollX: 5,
      scrollY: -7,
    });
    // a dot is at x = 5 + 12k and y = -7 + 12k. The viewport is 8x4 zoomed
    // units: x = -7 and 5, y = -7 only (5 is below the viewport)
    const centers = arc.mock.calls.map(([x, y]) => [x, y]);
    expect(centers).toEqual([
      [-7, -7],
      [5, -7],
    ]);
  });

  it("fills the viewport in zoomed units at zoom 1 and 2", () => {
    // the canvas is 240x120 at every zoom: the viewport in zoomed units is
    // 240x120 at zoom 1 and 120x60 at zoom 2
    for (const zoom of [1, 2]) {
      const { dotFills, rectTransforms } = render2d({
        renderDotGrid: true,
        zoom,
      });
      expect(dotFills).toHaveLength(1);
      expect(dotFills[0]).toEqual([0, 0, WIDTH / zoom, HEIGHT / zoom]);
      // the context is scaled by zoom
      expect(rectTransforms[rectTransforms.length - 1].a).toBe(zoom);
    }
  });

  it("scales the tile to 12 scene units, also at a fractional device scale", () => {
    // 12 x 1.5 x 1.25 = 22.5 device px: the tile has 23 px, and the matrix
    // scales it back to 12 units
    const { transforms } = render2d({
      renderDotGrid: true,
      zoom: 1.5,
      scale: 1.25,
    });
    expect(transforms).toHaveLength(1);
    expect(transforms[0].a).toBeCloseTo(12 / 23);
    expect(transforms[0].d).toBeCloseTo(12 / 23);
  });

  it("aligns the dots to scene 0,0 and moves them with the scroll", () => {
    // the dot is at the center of the tile (6 units)
    const [none] = render2d({ renderDotGrid: true }).transforms;
    expect([none.e, none.f]).toEqual([-6, -6]);
    const [moved] = render2d({
      renderDotGrid: true,
      scrollX: 5,
      scrollY: 7,
    }).transforms;
    expect([moved.e, moved.f]).toEqual([-1, 1]);
    // 30 % 12 = 6: one period gives the same dots
    const [period] = render2d({
      renderDotGrid: true,
      scrollX: 24,
      scrollY: 36,
    }).transforms;
    expect([period.e, period.f]).toEqual([-6, -6]);
  });

  it("keeps the alignment for a negative scroll", () => {
    // -5 % 12 is -5 in JS: the dots are at -5 + 12 k units (7 mod 12), and
    // the tile origin is 6 units before the dot
    const [{ e, f }] = render2d({
      renderDotGrid: true,
      scrollX: -5,
      scrollY: -7,
    }).transforms;
    expect([e, f]).toEqual([-11, -13]);
    expect((e! + 6 + 12 * 10) % 12).toBe(7);
    expect((f! + 6 + 12 * 10) % 12).toBe(5);
  });

  it("draws the dots in the flipped coordinates of the viewport", () => {
    const flip = { horizontal: true, vertical: false };
    const { dotFills, rectTransforms } = render2d({
      renderDotGrid: true,
      viewpointFlip: flip,
    });
    expect(dotFills).toHaveLength(1);
    expect(dotFills[0]).toEqual([0, 0, WIDTH, HEIGHT]);
    // the flip mirrors x and keeps y
    const matrix = rectTransforms[rectTransforms.length - 1];
    expect(matrix.a).toBe(-1);
    expect(matrix.d).toBe(1);
    expect(matrix.e).toBe(WIDTH);
  });

  it.each([0, 30, 90])(
    "moves the line grid with the scroll in a view at %s degrees, on the pixel grid only at a right angle",
    (degrees) => {
      const { moveTo, lineTo } = render2d({
        renderGrid: true,
        scrollX: 7.3,
        scrollY: -13.4,
        viewpointRotation: ((degrees * Math.PI) / 180) as Radians,
      });
      const modulo = (value: number) => ((value % 20) + 20) % 20;
      // the scroll is on whole pixels at a right angle, and a line covers one
      const [expectedX, expectedY] = degrees === 30 ? [7.3, 6.6] : [7.5, 7.5];
      moveTo.mock.calls.forEach(([x1, y1], i) => {
        const [x2] = lineTo.mock.calls[i];
        if (x1 === x2) {
          expect(modulo(x1)).toBeCloseTo(expectedX);
        } else {
          expect(modulo(y1)).toBeCloseTo(expectedY);
        }
      });
      expect(moveTo).toHaveBeenCalled();
    },
  );

  it("keeps an export upright", () => {
    const { context } = render2d({
      isExporting: true,
      viewpointRotation: 0.5 as Radians,
      viewpointFlip: { horizontal: true, vertical: false },
    });
    // the transform that the scene was drawn with
    const { a, b, c, d } = context.getTransform();
    expect([a, b, c, d]).toEqual([1, 0, 0, 1]);
  });

  describe.each([30, 90, -135])("in a view turned by %s degrees", (degrees) => {
    const view = {
      viewpointFlip: { horizontal: true, vertical: false },
      viewpointRotation: ((degrees * Math.PI) / 180) as Radians,
      scrollX: 7,
      scrollY: -13,
    };
    /** the corners of the canvas in the units that the grids draw in */
    const getCorners = (zoom: number) =>
      [
        [0, 0],
        [WIDTH, 0],
        [WIDTH, HEIGHT],
        [0, HEIGHT],
      ].map(([clientX, clientY]) =>
        viewportCoordsToSceneCoords(
          { clientX, clientY },
          {
            ...view,
            zoom: { value: zoom as any },
            scrollX: 0,
            scrollY: 0,
            offsetLeft: 0,
            offsetTop: 0,
            width: WIDTH,
            height: HEIGHT,
          },
        ),
      );

    it("fills all of the canvas with dots", () => {
      const { dotFills } = render2d({ renderDotGrid: true, ...view });
      const [x, y, width, height] = dotFills[0] as number[];
      for (const corner of getCorners(1)) {
        expect(corner.x).toBeGreaterThanOrEqual(x - 1e-6);
        expect(corner.x).toBeLessThanOrEqual(x + width + 1e-6);
        expect(corner.y).toBeGreaterThanOrEqual(y - 1e-6);
        expect(corner.y).toBeLessThanOrEqual(y + height + 1e-6);
      }
    });

    it("draws the single dots of a high zoom up to each corner", () => {
      const { arc } = render2d({ renderDotGrid: true, zoom: 30, ...view });
      expect(arc).toHaveBeenCalled();
      const xs = arc.mock.calls.map(([x]) => x);
      const ys = arc.mock.calls.map(([, y]) => y);
      for (const corner of getCorners(30)) {
        // less than a step (12) from the corner to the outer dots
        expect(corner.x).toBeGreaterThan(Math.min(...xs) - 1e-6);
        expect(corner.x).toBeLessThan(Math.max(...xs) + 12);
        expect(corner.y).toBeGreaterThan(Math.min(...ys) - 1e-6);
        expect(corner.y).toBeLessThan(Math.max(...ys) + 12);
      }
      // still on the lattice of the scroll
      expect((((xs[0] - 7) % 12) + 12) % 12).toBeCloseTo(0);
    });

    it("draws the line grid up to each corner", () => {
      const { moveTo, lineTo } = render2d({ renderGrid: true, ...view });
      const lines = moveTo.mock.calls.map(([x1, y1], i) => {
        const [x2, y2] = lineTo.mock.calls[i];
        return { x1, y1, x2, y2 };
      });
      const vertical = lines.filter((line) => line.x1 === line.x2);
      const horizontal = lines.filter((line) => line.y1 === line.y2);
      for (const { x, y } of getCorners(1)) {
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
    });
  });

  it("multiplies the alpha of the dot colors by the strength", () => {
    expect(
      render2d({ renderDotGrid: true, dotGridStrength: 0.8 }).alphas,
    ).toEqual([0.8]);
    // the colors carry the alpha: the default strength keeps it as is
    expect(render2d({ renderDotGrid: true }).alphas).toEqual([1]);
  });

  it("clamps the strength to 0-1 and draws nothing at 0", () => {
    expect(clampDotGridStrength(-3)).toBe(0);
    expect(clampDotGridStrength(5)).toBe(1);
    expect(clampDotGridStrength(0.3)).toBe(0.3);
    expect(clampDotGridStrength(undefined)).toBe(1);
    expect(clampDotGridStrength(NaN)).toBe(1);
    expect(
      render2d({ renderDotGrid: true, dotGridStrength: 9 }).alphas,
    ).toEqual([1]);
    expect(
      render2d({ renderDotGrid: true, dotGridStrength: 0 }).createPattern,
    ).not.toHaveBeenCalled();
  });
});

describe("canvas dot grid: the lander's values", () => {
  /** the lander's values: no spacing or bold step from the test helper */
  const lander = { dotGridSpacing: undefined, dotGridBoldEvery: undefined };

  it("draws dots every 20 units and bold dots every 100 units", () => {
    const { transforms, dotFills } = render2d({
      renderDotGrid: true,
      ...lander,
    });
    // the regular layer, then the bold layer on top
    expect(dotFills).toHaveLength(2);
    expect(transforms[0].a).toBeCloseTo(20 / 20);
    expect([transforms[0].e, transforms[0].f]).toEqual([-10, -10]);
    expect(transforms[1].a).toBeCloseTo(100 / 100);
    expect([transforms[1].e, transforms[1].f]).toEqual([-50, -50]);
  });

  it("keeps only the bold dots when zoomed far out", () => {
    // 20 x 0.2 = 4 px is below 6; 100 x 0.2 = 20 px is not
    expect(
      render2d({ renderDotGrid: true, zoom: 0.2, ...lander }).dotFills,
    ).toHaveLength(1);
    // 100 x 0.05 = 5 px: no dots at all
    expect(
      render2d({ renderDotGrid: true, zoom: 0.05, ...lander }).dotFills,
    ).toHaveLength(0);
  });

  it("draws one layer for `boldEvery: 0`", () => {
    expect(
      render2d({ renderDotGrid: true, dotGridBoldEvery: 0 }).dotFills,
    ).toHaveLength(1);
  });

  it("uses the theme's default colors, with the alpha in the color", () => {
    const tileColors = (theme: typeof THEME[keyof typeof THEME]) => {
      const fillStyles: string[] = [];
      const arc = vi
        .spyOn(CanvasRenderingContext2D.prototype, "arc")
        .mockImplementation(function (this: CanvasRenderingContext2D) {
          fillStyles.push(this.fillStyle as string);
        });
      // tiles are cached by size and color: a new size each time
      render2d({ renderDotGrid: true, theme, ...lander, zoom: 1.37 });
      arc.mockRestore();
      return fillStyles;
    };
    const normalize = (color: string) => {
      const context = document.createElement("canvas").getContext("2d")!;
      context.fillStyle = color;
      return context.fillStyle;
    };
    expect(tileColors(THEME.LIGHT)).toEqual(
      [
        DEFAULT_DOT_GRID_COLORS.light.color,
        DEFAULT_DOT_GRID_COLORS.light.boldColor,
      ].map(normalize),
    );
    expect(tileColors(THEME.DARK)).toEqual(
      [
        DEFAULT_DOT_GRID_COLORS.dark.color,
        DEFAULT_DOT_GRID_COLORS.dark.boldColor,
      ].map(normalize),
    );
  });

  it("draws with the style's spacing, radius and colors", () => {
    const { transforms, arc } = render2d({
      renderDotGrid: true,
      dotGridSpacing: 16,
      dotGridBoldEvery: 4,
      dotGridRadius: 2,
      dotGridBoldRadius: 3,
      dotGridColor: "#ff0000",
      dotGridBoldColor: "#00ff00",
    });
    expect(transforms[0].e).toBe(-8);
    expect(transforms[1].e).toBe(-32);
    // the scene context gets no arc: the dots are in the tiles
    expect(arc).not.toHaveBeenCalled();
  });

  it("uses the lander's values for invalid style numbers", () => {
    const { transforms } = render2d({
      renderDotGrid: true,
      dotGridSpacing: -4,
      dotGridBoldEvery: NaN,
    });
    expect(transforms[0].e).toBe(-10);
    expect(transforms[1].e).toBe(-50);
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
