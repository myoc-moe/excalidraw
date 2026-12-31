import React from "react";
import { vi } from "vitest";

import { KEYS, THEME, viewportCoordsToSceneCoords } from "@excalidraw/common";
import { elementWithCanvasCache } from "@excalidraw/element";

import type { Bounds } from "@excalidraw/common";
import type { Radians } from "@excalidraw/math";
import type { FileId } from "@excalidraw/element/types";

import { Excalidraw } from "../index";
import { CanvasLayers } from "../renderer/canvasLayers";
import { getOverviewArea, Overview } from "../renderer/overview";
import {
  getViewMatrix,
  invertMatrix,
  multiplyMatrices,
} from "../renderer/viewMatrix";

import { API } from "./helpers/api";
import { createLoadedImage, FakeImageWorker } from "./helpers/fakeImageWorker";
import { Keyboard } from "./helpers/ui";
import {
  act,
  fireEvent,
  GlobalTestState,
  mockBoundingClientRect,
  render,
  restoreOriginalGetBoundingClientRect,
  unmountComponent,
  waitFor,
} from "./test-utils";

import type { Matrix } from "../renderer/viewMatrix";
import type { AppState, NormalizedZoomValue } from "../types";

const { h } = window;

const browser = vi.hoisted(() => ({ isIOS: false }));

vi.mock("@excalidraw/common", async (importOriginal) => {
  const module = await importOriginal<typeof import("@excalidraw/common")>();
  const { mockThrottleRAF } = await import("./helpers/mocks");
  return {
    ...module,
    throttleRAF: mockThrottleRAF,
    get isIOS() {
      return browser.isIOS;
    },
  };
});

const applyMatrix = ([a, b, c, d, e, f]: Matrix, x: number, y: number) => ({
  x: a * x + c * y + e,
  y: b * x + d * y + f,
});

const createView = (view: Partial<AppState>) => ({
  zoom: { value: 1 as NormalizedZoomValue },
  scrollX: 0,
  scrollY: 0,
  width: 800,
  height: 600,
  viewpointFlip: { horizontal: false, vertical: false },
  viewpointRotation: 0 as Radians,
  ...view,
});

describe("view matrix", () => {
  const views = {
    upright: createView({
      zoom: { value: 0.7 as NormalizedZoomValue },
      scrollX: 123.4,
      scrollY: -56.7,
    }),
    far: createView({ scrollX: -1e6, scrollY: 1e6 }),
    flipped: createView({
      zoom: { value: 2 as NormalizedZoomValue },
      scrollX: 10,
      viewpointFlip: { horizontal: true, vertical: false },
    }),
    turned: createView({
      zoom: { value: 1.5 as NormalizedZoomValue },
      scrollY: 40,
      viewpointFlip: { horizontal: false, vertical: true },
      viewpointRotation: 0.6 as Radians,
    }),
  };

  it.each(Object.entries(views))(
    "maps the scene to the screen: %s",
    (_, view) => {
      for (const [x, y] of [
        [0, 0],
        [800, 600],
        [250, 100],
      ]) {
        const scene = viewportCoordsToSceneCoords(
          { clientX: x, clientY: y },
          { ...view, offsetLeft: 0, offsetTop: 0 },
        );
        const screen = applyMatrix(getViewMatrix(view), scene.x, scene.y);
        expect(screen.x).toBeCloseTo(x, 5);
        expect(screen.y).toBeCloseTo(y, 5);
      }
    },
  );

  it("moves a drawing from one view to another", () => {
    for (const from of Object.values(views)) {
      for (const to of Object.values(views)) {
        const move = multiplyMatrices(
          getViewMatrix(to),
          invertMatrix(getViewMatrix(from)),
        );
        const drawnAt = applyMatrix(getViewMatrix(from), 30, 70);
        const moved = applyMatrix(move, drawnAt.x, drawnAt.y);
        const expected = applyMatrix(getViewMatrix(to), 30, 70);
        expect(moved.x).toBeCloseTo(expected.x, 4);
        expect(moved.y).toBeCloseTo(expected.y, 4);
      }
    }
  });
});

describe("overview area", () => {
  const view: Bounds = [0, 0, 100, 100];

  it("is the whole board", () => {
    const board: Bounds = [-300, -300, 500, 500];
    expect(getOverviewArea(board, view)).toBe(board);
  });

  it("is the part around the view on a very large board", () => {
    const board: Bounds = [-100, -10_000, 10_000, 10_000];
    expect(getOverviewArea(board, view)).toEqual([-100, -350, 450, 450]);
  });

  it("is nothing far from a very large board", () => {
    expect(getOverviewArea([5_000, 0, 20_000, 1_000], view)).toBeNull();
  });
});

describe("canvas layers", () => {
  const sceneCanvas = () => GlobalTestState.canvas;
  const wrapper = () => sceneCanvas().parentElement!;
  const ground = () => wrapper().children[0] as HTMLElement;
  const dots = () => ground().children[0] as HTMLElement;
  const grid = () => ground().querySelector("canvas");
  const overview = () => wrapper().children[1] as HTMLCanvasElement;
  const contextOf = (canvas: HTMLCanvasElement) =>
    canvas.getContext("2d") as any;

  /** how often the scene is drawn while `run` runs */
  const countDraws = (run: () => void) => {
    const { clearRect } = contextOf(sceneCanvas());
    clearRect.mockClear();
    run();
    return clearRect.mock.calls.length;
  };

  /** one step of a zoom gesture */
  const zoomTo = (
    zoom: number,
    view: Partial<
      Pick<AppState, "scrollX" | "scrollY" | "viewpointRotation">
    > = {},
  ) => {
    const { scrollX, scrollY, viewpointRotation } = { ...h.state, ...view };
    API.setAppState({
      zoom: { value: zoom as NormalizedZoomValue },
      shouldCacheIgnoreZoom: true,
      scrollX,
      scrollY,
      viewpointRotation,
    });
  };

  /** every canvas that is created from now on */
  const collectCanvases = () => {
    const canvases: HTMLCanvasElement[] = [];
    const createElement = document.createElement.bind(document);
    vi.spyOn(document, "createElement").mockImplementation(((name: string) => {
      const element = createElement(name);
      if (element instanceof HTMLCanvasElement) {
        canvases.push(element);
      }
      return element;
    }) as typeof document.createElement);
    return canvases;
  };

  const endZoom = () => API.setAppState({ shouldCacheIgnoreZoom: false });

  const makeOverview = () => act(() => vi.advanceTimersByTime(250));

  const setup = async (props = {}, Wrapper: React.ElementType = "div") => {
    await render(
      <Wrapper>
        <Excalidraw {...props} />
      </Wrapper>,
    );
    vi.useFakeTimers();
    API.setAppState({ width: 800, height: 600, scrollX: 0, scrollY: 0 });
    API.setElements([
      API.createElement({
        type: "rectangle",
        id: "inside",
        x: 100,
        y: 100,
        width: 100,
        height: 100,
      }),
      API.createElement({
        type: "rectangle",
        id: "outside",
        x: 1500,
        y: 100,
        width: 100,
        height: 100,
      }),
    ]);
  };

  beforeEach(() => {
    FakeImageWorker.install();
  });

  afterEach(() => {
    vi.useRealTimers();
    unmountComponent();
    restoreOriginalGetBoundingClientRect();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("moves the drawing during a zoom, and draws at its end", async () => {
    await setup();
    expect(
      countDraws(() => {
        zoomTo(1.2);
        zoomTo(2, { scrollX: -50, scrollY: -25 });
      }),
    ).toBe(0);
    expect(sceneCanvas().style.transform).toBe("matrix(2, 0, 0, 2, -100, -50)");
    expect(sceneCanvas().style.imageRendering).toBe("auto");

    expect(countDraws(endZoom)).toBe(1);
    expect(sceneCanvas().style.transform).toBe("");
    expect(sceneCanvas().style.imageRendering).toBe("");
  });

  it("moves the drawing for steps of the wheel", async () => {
    await setup();
    makeOverview();
    expect(
      countDraws(() => {
        for (let step = 0; step < 5; step++) {
          fireEvent.wheel(GlobalTestState.interactiveCanvas, {
            deltaY: 10,
            ctrlKey: true,
          });
        }
      }),
    ).toBe(0);
    expect(sceneCanvas().style.transform).not.toBe("");
    expect(countDraws(() => act(() => vi.advanceTimersByTime(80)))).toBe(1);
  });

  describe("pan by hand", () => {
    const canvas = () => GlobalTestState.interactiveCanvas;
    const pointer = (clientX: number, extra = {}) => ({
      clientX,
      clientY: 300,
      ...extra,
    });
    const nextFrame = () => act(() => vi.advanceTimersByTime(16));

    /** a drag with steps of 10 px, not released */
    const drag = (extra = {}) => {
      fireEvent.pointerDown(canvas(), pointer(400, extra));
      for (let step = 1; step <= 8; step++) {
        fireEvent.pointerMove(canvas(), pointer(400 - step * 10, extra));
        nextFrame();
      }
    };
    const wheel = (extra = {}) => {
      for (let step = 0; step < 8; step++) {
        fireEvent.wheel(canvas(), { deltaX: 10, deltaY: 0, ...extra });
        nextFrame();
      }
    };

    it.each<[string, () => void]>([
      [
        "the hand tool",
        () => {
          act(() => h.app.setActiveTool({ type: "hand" }));
          drag();
        },
      ],
      [
        "space and a drag",
        () => {
          Keyboard.keyDown(KEYS.SPACE);
          drag();
          Keyboard.keyUp(KEYS.SPACE);
        },
      ],
      ["the middle button", () => drag({ button: 1 })],
      ["the right button", () => drag({ button: 2 })],
      [
        "a scrollbar",
        () => {
          const pointerDownState = {
            lastCoords: { x: 400, y: 300 },
            scrollbars: { isOverHorizontal: true },
          };
          for (let step = 1; step <= 8; step++) {
            act(() => {
              (h.app as any).handlePointerMoveOverScrollbars(
                pointer(400 + step * 10),
                pointerDownState,
              );
            });
            nextFrame();
          }
        },
      ],
      ["the scroll of a trackpad", () => wheel()],
      ["Shift and the wheel", () => wheel({ deltaY: 10, shiftKey: true })],
    ])("moves the drawing with %s, and draws at the end", async (_, pan) => {
      await setup({ handleKeyboardGlobally: true, autoFocus: true });
      API.setAppState({ wheelZoomsOnDefault: false });
      makeOverview();
      act(() => vi.advanceTimersByTime(100));
      expect(countDraws(pan)).toBe(0);
      expect(h.state.scrollX).toBeLessThan(0);
      expect(h.state.shouldCacheIgnoreZoom).toBe(false);
      expect(sceneCanvas().style.transform).toBe(
        `matrix(1, 0, 0, 1, ${h.state.scrollX}, 0)`,
      );
      fireEvent.pointerUp(canvas(), pointer(320));
      expect(countDraws(() => act(() => vi.advanceTimersByTime(100)))).toBe(1);
      expect(sceneCanvas().style.transform).toBe("");
    });

    it("draws again when the view leaves the last drawing without an overview", async () => {
      await setup();
      expect(
        countDraws(() => {
          for (let step = 0; step < 20; step++) {
            act(() => {
              h.app.viewport.panBy({ x: -10, y: 0 }, { isPanStep: true });
            });
          }
        }),
        // the first step, and when the 120 px next to the view are used up
      ).toBe(2);
    });

    it("draws the sharp scene once when it starts before a zoom has settled", async () => {
      await setup();
      makeOverview();
      zoomTo(1.5);
      const step = () =>
        act(() => {
          h.app.viewport.panBy({ x: -10, y: 0 }, { isPanStep: true });
        });
      expect(countDraws(step)).toBe(0);
      expect(countDraws(endZoom)).toBe(1);
      expect(countDraws(step)).toBe(0);
    });

    it("does not draw when it goes on in the frame after a pause", async () => {
      await setup();
      makeOverview();
      const step = () =>
        act(() => {
          h.app.viewport.panBy({ x: -10, y: 0 }, { isPanStep: true });
        });
      step();
      expect(
        countDraws(() => {
          act(() => vi.advanceTimersByTime(81));
          step();
          act(() => vi.advanceTimersByTime(40));
        }),
      ).toBe(0);
      expect(countDraws(() => act(() => vi.advanceTimersByTime(100)))).toBe(1);
    });

    it.each([
      ["a finger", { pointerType: "touch", pointerId: 7 }],
      ["the middle button", { button: 1 }],
    ])("goes on while %s is down and the steps are slow", async (_, extra) => {
      await setup();
      act(() => h.app.setActiveTool({ type: "hand" }));
      makeOverview();
      fireEvent.pointerDown(canvas(), pointer(400, extra));
      expect(
        countDraws(() => {
          for (let step = 1; step <= 5; step++) {
            fireEvent.pointerMove(canvas(), pointer(400 - step * 10, extra));
            act(() => vi.advanceTimersByTime(150));
          }
        }),
      ).toBe(0);
      // held still
      expect(countDraws(() => act(() => vi.advanceTimersByTime(200)))).toBe(1);

      fireEvent.pointerMove(canvas(), pointer(340, extra));
      nextFrame();
      fireEvent.pointerUp(canvas(), pointer(340, extra));
      expect(
        countDraws(() => act(() => vi.advanceTimersByTime(100))),
      ).toBeGreaterThan(0);
    });

    it("draws at once when code moves the view", async () => {
      await setup();
      makeOverview();
      expect(
        countDraws(() =>
          act(() => {
            h.app.viewport.panBy({ x: -10, y: 0 });
          }),
        ),
      ).toBe(1);
      expect(sceneCanvas().style.transform).toBe("");
    });

    it("draws now and then for an image that the overview has no picture of", async () => {
      await setup();
      // too small for a worker
      h.app.imageCache.set("small" as FileId, {
        image: createLoadedImage(300, 200),
        blob: new Blob(),
        mimeType: "image/png",
      });
      const small = API.createElement({
        type: "image",
        id: "small",
        fileId: "small" as FileId,
        status: "saved",
        x: 810,
        y: 0,
        width: 100,
        height: 100,
      });
      API.setElements([...h.elements, small]);
      makeOverview();
      const draws = countDraws(() => {
        for (let step = 0; step < 35; step++) {
          act(() => {
            h.app.viewport.panBy({ x: -5, y: 0 }, { isPanStep: true });
          });
          nextFrame();
        }
      });
      expect(draws).toBe(1);
      expect(elementWithCanvasCache.has(h.elements[2])).toBe(true);
    });

    it("draws an edit at once, and moves on from there", async () => {
      await setup();
      makeOverview();
      const step = () =>
        act(() => {
          h.app.viewport.panBy({ x: -10, y: 0 }, { isPanStep: true });
        });
      step();
      expect(
        countDraws(() => API.updateElement(h.elements[0], { x: 120 })),
      ).toBeGreaterThan(0);
      expect(countDraws(step)).toBe(0);
    });

    it("stops with the editor", async () => {
      await setup();
      act(() => {
        h.app.viewport.panBy({ x: -10, y: 0 }, { isPanStep: true });
      });
      const layers = h.app.canvasLayers;
      expect(layers.isPanning()).toBe(true);
      unmountComponent();
      expect(layers.isPanning()).toBe(false);
    });
  });

  it("moves the drawing of a slightly turned view, and draws once at the end", async () => {
    await setup();
    API.setAppState({ viewpointRotation: 0.08 as Radians });
    makeOverview();
    const canvas = GlobalTestState.interactiveCanvas;
    const step = (run: () => void) => {
      run();
      act(() => vi.advanceTimersByTime(16));
      expect(sceneCanvas().style.transform).not.toBe("");
    };
    expect(
      countDraws(() => {
        for (let index = 0; index < 10; index++) {
          step(() =>
            fireEvent.wheel(canvas, {
              deltaY: 10,
              ctrlKey: true,
              clientX: 200,
              clientY: 100,
            }),
          );
        }
      }),
    ).toBe(0);
    expect(countDraws(() => act(() => vi.advanceTimersByTime(80)))).toBe(1);
    makeOverview();
    expect(
      countDraws(() => {
        for (let index = 0; index < 10; index++) {
          step(() =>
            act(() => {
              h.app.viewport.panBy({ x: -10, y: 6 }, { isPanStep: true });
            }),
          );
        }
      }),
    ).toBe(0);
    expect(countDraws(() => act(() => vi.advanceTimersByTime(300)))).toBe(1);
    expect(sceneCanvas().style.transform).toBe("");
  });

  describe("MyOC regression: an image in a corner outside of a turned screen", () => {
    /** at a point of the screen */
    const addImage = async (x: number, y: number) => {
      await setup();
      API.setAppState({ viewpointRotation: 0.5 as Radians });
      h.app.imageCache.set("small" as FileId, {
        image: createLoadedImage(300, 200),
        blob: new Blob(),
        mimeType: "image/png",
      });
      const { offsetLeft, offsetTop } = h.state;
      const middle = viewportCoordsToSceneCoords(
        { clientX: x + offsetLeft, clientY: y + offsetTop },
        h.state,
      );
      const image = API.createElement({
        type: "image",
        id: "small",
        fileId: "small" as FileId,
        status: "saved",
        x: middle.x - 10,
        y: middle.y - 10,
        width: 20,
        height: 20,
      });
      API.setElements([...h.elements, image]);
      act(() => vi.advanceTimersByTime(1000));
      return image;
    };

    it("is not drawn, and a move draws nothing for it", async () => {
      const image = await addImage(400, -150);
      expect(elementWithCanvasCache.has(image)).toBe(false);
      for (const move of [
        (step: number) => zoomTo(1 - step * 0.012),
        (step: number) => {
          act(() => h.app.viewport.panBy({ x: -5, y: 0 }, { isPanStep: true }));
          act(() => vi.advanceTimersByTime(step && 16));
        },
      ]) {
        expect(
          countDraws(() => {
            for (let step = 0; step < 30; step++) {
              move(step);
            }
          }),
        ).toBe(0);
        zoomTo(1);
        endZoom();
        act(() => vi.advanceTimersByTime(1000));
      }
    });

    it("is not in a drawing of more than the view", async () => {
      const image = await addImage(400, 300);
      // no overview: it draws more than the view
      API.updateElement(h.elements[0], { width: 120 });
      const update = vi.spyOn(CanvasLayers.prototype, "update");
      const drawWith = (x: number, y: number) => {
        API.updateElement(image, { x, y });
        update.mockClear();
        zoomTo(h.state.zoom.value - 0.1);
        const drawing = update.mock.results
          .map(({ value }) => value as ReturnType<CanvasLayers["update"]>)
          .find((result) => result?.shrink)!;
        const { shrink } = drawing;
        return {
          growth: 1 / shrink![0],
          isDrawn: drawing.visibleElements.some(({ id }) => id === image.id),
        };
      };
      const { x, y } = image;
      const { growth, isDrawn } = drawWith(x, y);
      expect(isDrawn).toBe(true);
      // near the corner of the upright box around the turned drawing
      const zoom = h.state.zoom.value - 0.1;
      const [width, height] = [400, 300].map((side) => (side * growth) / zoom);
      const [cos, sin] = [Math.cos(0.5), Math.sin(0.5)];
      const corner = drawWith(
        x + 0.9 * (width * cos + height * sin),
        y + 0.9 * (width * sin + height * cos),
      );
      expect(corner).toEqual({ growth, isDrawn: false });
    });
  });

  it("moves the drawing with a twist", async () => {
    await setup();
    makeOverview();
    expect(
      countDraws(() =>
        zoomTo(1, { viewpointRotation: (Math.PI / 2) as Radians }),
      ),
    ).toBe(0);
    // about the middle of the view
    expect(sceneCanvas().style.transform).toBe(
      "matrix(0, 1, -1, 0, 700, -100)",
    );
  });

  it("does not draw when the host changes the dots during a zoom", async () => {
    await setup({ dotGrid: { style: { radius: 1 } } });
    zoomTo(1.2);
    expect(
      countDraws(() =>
        GlobalTestState.renderResult.rerender(
          <div>
            <Excalidraw dotGrid={{ style: { radius: 2 } }} />
          </div>,
        ),
      ),
    ).toBe(0);
  });

  it.each<[string, () => void]>([
    ["an edit", () => API.updateElement(h.elements[0], { x: 120 })],
    [
      "a new element",
      () =>
        API.setElements([
          ...h.elements,
          API.createElement({ type: "ellipse" }),
        ]),
    ],
    ["the theme", () => API.setAppState({ theme: THEME.DARK })],
    [
      "the selection",
      () => API.setAppState({ selectedElementIds: { inside: true } }),
    ],
    ["the size of the editor", () => API.setAppState({ width: 700 })],
    [
      "a flip",
      () =>
        API.setAppState({
          viewpointFlip: { horizontal: true, vertical: false },
        }),
    ],
    ["a pan away from the drawing", () => API.setAppState({ scrollX: -500 })],
  ])("draws at once during a zoom after %s", async (_, change) => {
    await setup();
    zoomTo(1.1);
    expect(countDraws(change)).toBeGreaterThan(0);
    // the drawing is 1.3 times as large as the view
    const { transform } = sceneCanvas().style;
    expect(transform).toMatch(/^matrix\(1\.3\d*, 0, 0, 1\.3\d*, -/);
    // and goes on from there
    expect(countDraws(() => zoomTo(1.2))).toBe(0);
    expect(sceneCanvas().style.transform).not.toBe(transform);
  });

  it("draws during a zoom for a new image or GIF frame, not for sharper images", async () => {
    await setup();
    zoomTo(1.1);
    const repaint = (kind?: "frame" | "sharpness") =>
      countDraws(() =>
        act(() => {
          h.app.imagePlaceholderUpdateEmitter.trigger(kind);
          vi.advanceTimersByTime(20);
        }),
      );
    expect(repaint()).toBe(1);
    expect(repaint("frame")).toBe(1);
    expect(repaint("sharpness")).toBe(0);
  });

  it("moves the dots with the view, and not on the scene", async () => {
    await setup();
    contextOf(sceneCanvas()).fillRect.mockClear();
    const { transform } = dots().style;
    API.setAppState({ scrollX: 5 });
    expect(contextOf(sceneCanvas()).fillRect).not.toHaveBeenCalled();
    expect(dots().style.transform).not.toBe(transform);
    expect(grid()).toBeNull();
  });

  it("does not touch the ground for an edit", async () => {
    await setup({ gridModeEnabled: true });
    const { clearRect } = contextOf(grid()!);
    clearRect.mockClear();
    API.updateElement(h.elements[0], { x: 120 });
    expect(clearRect).not.toHaveBeenCalled();
    API.setAppState({ scrollX: 5 });
    expect(clearRect).toHaveBeenCalled();
  });

  it("swaps the dots and the line grid", async () => {
    await setup();
    expect([dots().hidden, !!grid()]).toEqual([false, false]);
    API.setAppState({ gridModeEnabled: true });
    expect([dots().hidden, !!grid()]).toEqual([true, true]);
    API.setAppState({ gridModeEnabled: false });
    expect([dots().hidden, !!grid()]).toEqual([false, false]);
  });

  it("moves the dots on each step of a zoom", async () => {
    await setup();
    const { backgroundSize } = dots().style;
    expect(countDraws(() => zoomTo(1.1))).toBe(0);
    expect(dots().style.backgroundSize).not.toBe(backgroundSize);
  });

  describe("dots in a turned view, on an iPad", () => {
    const turn = (degrees: number) =>
      API.setAppState({
        viewpointRotation: ((degrees * Math.PI) / 180) as Radians,
      });
    const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

    beforeEach(async () => {
      browser.isIOS = true;
      await setup();
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
      browser.isIOS = false;
    });

    it("are away during a zoom, also when the fingers rest, and come back at its end", () => {
      turn(20);
      wait(300);
      expect(dots().hidden).toBe(false);
      const { backgroundSize } = dots().style;
      for (const zoom of [1.1, 1.2, 1.3]) {
        zoomTo(zoom);
        expect(dots().hidden).toBe(true);
        wait(500);
        expect(dots().hidden).toBe(true);
      }
      // no step gave them a picture
      expect(dots().style.backgroundSize).toBe(backgroundSize);
      API.setAppState({ shouldCacheIgnoreZoom: false });
      expect(dots().hidden).toBe(false);
      expect(dots().style.backgroundSize).not.toBe(backgroundSize);
    });

    it("are away while the view turns, or gets another size", () => {
      for (const degrees of [20, 25, 30]) {
        turn(degrees);
        wait(299);
        expect(dots().hidden).toBe(true);
      }
      wait(1);
      expect(dots().hidden).toBe(false);
      API.setAppState({ height: 500 });
      expect(dots().hidden).toBe(true);
      wait(300);
      expect(dots().hidden).toBe(false);
    });

    it("show again after a loss of pictures while they were away", () => {
      turn(20);
      h.app.canvasLayers.reset();
      wait(300);
      expect(dots().hidden).toBe(true);
      API.setAppState({ scrollX: 5 });
      expect(dots().hidden).toBe(false);
    });

    // at 300%, each dot is an image of its own
    it.each([1, 3])("stay during a pan, at zoom %s", (zoom) => {
      zoomTo(zoom);
      API.setAppState({ shouldCacheIgnoreZoom: false });
      turn(20);
      wait(300);
      for (let scrollX = 7; scrollX < 300; scrollX += 7) {
        const { transform } = dots().style;
        API.setAppState({ scrollX, scrollY: scrollX / 2 });
        expect(dots().hidden).toBe(false);
        expect(dots().style.transform).not.toBe(transform);
      }
    });

    it("come back at once at a right angle, and go with the setting", () => {
      turn(20);
      turn(90);
      expect(dots().hidden).toBe(false);
      turn(100);
      API.setAppState({ gridModeEnabled: true });
      wait(300);
      expect(dots().hidden).toBe(true);
    });

    it("stay on a computer, and in an upright view", () => {
      zoomTo(1.1);
      expect(dots().hidden).toBe(false);
      browser.isIOS = false;
      turn(20);
      expect(dots().hidden).toBe(false);
    });

    it("start no timer after the editor has closed", () => {
      turn(20);
      const element = dots();
      unmountComponent();
      wait(300);
      expect(element.hidden).toBe(true);
    });
  });

  it("draws the line grid at a lower resolution during a zoom", async () => {
    vi.stubGlobal("devicePixelRatio", 3);
    await setup({ gridModeEnabled: true });
    expect(grid()!.width).toBe(2400);
    zoomTo(1.1);
    expect(grid()!.width).toBe(800);
    expect(grid()!.style.width).toBe("800px");
    endZoom();
    expect(grid()!.width).toBe(2400);
  });

  it("fills the edges from the overview, without the part that the scene covers", async () => {
    await setup();
    API.setAppState({ scrollX: -1000 });
    API.setAppState({ scrollX: 0 });
    expect(overview().width).toBe(0);
    makeOverview();
    expect(Math.max(overview().width, overview().height)).toBe(1536);
    expect(overview().style.visibility).toBe("hidden");

    const context = contextOf(overview());
    context.clearRect.mockClear();
    zoomTo(0.5);
    expect(overview().style.visibility).toBe("visible");
    // the board starts 50 before the first element
    const scale = 1536 / 1600;
    const [a, , , , e, f] = overview()
      .style.transform.match(/[-\d.]+/g)!
      .map(Number);
    expect(a).toBeCloseTo(0.5 / scale);
    expect(e).toBeCloseTo(25, 0);
    expect(f).toBeCloseTo(25, 0);
    // all of it, then the hole
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    const [x, y, width, height] = context.clearRect.mock.calls[1];
    expect(x).toBeCloseTo(1.5 / scale, 1);
    expect(y).toBeCloseTo(1.5 / scale, 1);
    expect(width).toBeCloseTo(800 - 3 / scale, 1);
    expect(height).toBeCloseTo(600 - 3 / scale, 1);

    // cut once for each gesture
    zoomTo(0.4);
    expect(context.clearRect).toHaveBeenCalledTimes(2);
    endZoom();
    expect(overview().style.visibility).toBe("hidden");
  });

  it("makes the overview again only when it must", async () => {
    await setup();
    makeOverview();
    /** setting the size of a canvas is how a picture starts */
    const isMadeAgain = (change: () => void) => {
      const setWidth = vi.spyOn(overview(), "width", "set");
      change();
      makeOverview();
      const { length } = setWidth.mock.calls;
      setWidth.mockRestore();
      return length > 0;
    };
    expect(isMadeAgain(() => API.setAppState({ scrollX: 10 }))).toBe(false);
    expect(
      isMadeAgain(() => {
        zoomTo(1.5);
        endZoom();
      }),
    ).toBe(false);
    // it was drawn without a bitmap before
    expect(isMadeAgain(() => API.setAppState({ scrollX: -1000 }))).toBe(false);
    expect(
      isMadeAgain(() => API.updateElement(h.elements[0], { x: 120 })),
    ).toBe(true);
    expect(
      isMadeAgain(() =>
        API.setAppState({ frameRendering: { ...h.state.frameRendering } }),
      ),
    ).toBe(true);
    expect(
      isMadeAgain(() => API.setAppState({ viewBackgroundColor: "#123456" })),
    ).toBe(true);
    expect(
      isMadeAgain(() =>
        act(() => {
          h.app.imagePlaceholderUpdateEmitter.trigger("frame");
        }),
      ),
    ).toBe(false);
  });

  it("draws now and then during a zoom out without an overview that is up to date", async () => {
    await setup();
    makeOverview();
    API.updateElement(h.elements[0], { x: 120 });
    // else the edges are blank until the end
    expect(countDraws(() => zoomTo(0.95))).toBe(1);
    expect(overview().style.visibility).toBe("hidden");
    expect(countDraws(() => zoomTo(0.8))).toBe(0);
    expect(countDraws(() => zoomTo(0.6))).toBe(1);
    // the same when the view only moves
    expect(countDraws(() => zoomTo(0.6, { scrollX: -100 }))).toBe(0);
    expect(countDraws(() => zoomTo(0.6, { scrollX: -500 }))).toBe(1);
  });

  describe("MyOC regression: no picture is cut off at the edge of the old view", () => {
    const canvas = () => GlobalTestState.interactiveCanvas;
    const nextFrame = () => act(() => vi.advanceTimersByTime(16));
    const finger = (pointerId: number, clientX: number) => ({
      pointerType: "touch",
      pointerId,
      clientX,
      clientY: 300,
    });

    afterEach(() => {
      // else the fingers stay down in the next test
      fireEvent.pointerUp(canvas(), finger(1, 100));
      fireEvent.pointerUp(canvas(), finger(2, 700));
    });

    /** a board much larger than the view */
    const setupBoard = async (view: Partial<AppState> = {}) => {
      await setup();
      API.setElements(
        Array.from({ length: 400 }, (_, index) =>
          API.createElement({
            type: "rectangle",
            id: `${index}`,
            x: ((index % 20) - 8) * 200,
            y: (Math.floor(index / 20) - 8) * 200,
            width: 150,
            height: 150,
          }),
        ),
      );
      API.setAppState(view as AppState);
    };

    /** Elements in the view that are not in the last drawing, and corners of
     * the view that the canvas of the scene does not reach. */
    const findBlanks = () => {
      const view = getViewMatrix(h.state);
      const { transform } = sceneCanvas().style;
      const toCanvas = invertMatrix(
        (transform
          ? transform.match(/-?[\d.]+(e-?\d+)?/g)!.map(Number)
          : [1, 0, 0, 1, 0, 0]) as unknown as Matrix,
      );
      const { width, height } = h.state;
      const corners = [
        [0, 0],
        [width, 0],
        [0, height],
        [width, height],
      ].filter(([x, y]) => {
        const point = applyMatrix(toCanvas, x, y);
        return (
          Math.min(point.x, point.y) < -0.5 ||
          point.x > width + 0.5 ||
          point.y > height + 0.5
        );
      });

      const { clearRect, drawImage } = contextOf(sceneCanvas());
      const lastClear = clearRect.mock.invocationCallOrder.at(-1);
      const drawn = new Set(
        drawImage.mock.calls
          .filter(
            (_: unknown, index: number) =>
              drawImage.mock.invocationCallOrder[index] > lastClear,
          )
          .map(([source]: unknown[]) => source),
      );
      const elements = h.elements.filter((element) => {
        const center = applyMatrix(view, element.x + 75, element.y + 75);
        return (
          center.x > 0 &&
          center.y > 0 &&
          center.x < width &&
          center.y < height &&
          !drawn.has(elementWithCanvasCache.get(element)?.canvas)
        );
      });
      return [...corners, ...elements.map(({ id }) => id)];
    };

    const animate = (target: Bounds) => {
      act(() => {
        h.app.viewport.setViewport({
          target,
          fit: "contain",
          animation: { duration: 300 },
        } as any);
      });
      return Array.from({ length: 25 }, () => nextFrame);
    };

    const moves: Record<string, () => (() => void)[]> = {
      "a viewpoint animation that zooms out": () =>
        animate([-400, -300, 1200, 900]),
      "a viewpoint animation to the side": () => animate([500, 300, 1300, 900]),
      "a zoom out with the wheel": () =>
        Array.from({ length: 20 }, () => () => {
          fireEvent.wheel(canvas(), {
            deltaY: 5,
            ctrlKey: true,
            clientX: 100,
            clientY: 500,
          });
          nextFrame();
        }),
      "a pinch": () => {
        fireEvent.pointerDown(canvas(), finger(1, 100));
        fireEvent.pointerDown(canvas(), finger(2, 700));
        return Array.from({ length: 15 }, (_, step) => () => {
          fireEvent.pointerMove(canvas(), finger(2, 700 - step * 30));
          nextFrame();
        });
      },
      "a pinch that also turns the view": () =>
        Array.from({ length: 15 }, (_, step) => () => {
          zoomTo(1 - step * 0.03, {
            viewpointRotation: (h.state.viewpointRotation + 0.02) as Radians,
          });
        }),
      "a fast pan": () =>
        Array.from({ length: 12 }, () => () => {
          act(() => {
            h.app.viewport.panBy({ x: -50, y: 35 }, { isPanStep: true });
          });
          nextFrame();
        }),
    };
    const views = {
      upright: {},
      turned: { viewpointRotation: 0.5 as Radians },
      "slightly turned": { viewpointRotation: 0.08 as Radians },
      flipped: { viewpointFlip: { horizontal: true, vertical: false } },
    };

    it.each(
      Object.keys(moves).flatMap((move) =>
        Object.keys(views).map((view) => [move, view] as const),
      ),
    )("during %s, %s", async (move, view) => {
      // the overview is never ready
      vi.spyOn(Overview.prototype, "build").mockReturnValue();
      await setupBoard(views[view as keyof typeof views]);
      const { scrollX, scrollY, zoom } = h.state;
      expect(findBlanks()).toEqual([]);
      let movedFrames = 0;
      for (const step of moves[move]()) {
        step();
        expect(findBlanks()).toEqual([]);
        movedFrames += sceneCanvas().style.transform ? 1 : 0;
      }
      expect(movedFrames).toBeGreaterThan(5);
      expect([h.state.scrollX, h.state.scrollY, h.state.zoom]).not.toEqual([
        scrollX,
        scrollY,
        zoom,
      ]);
    });

    it("draws an element that the host shows in the view with an offset", async () => {
      vi.spyOn(Overview.prototype, "build").mockReturnValue();
      await setup();
      API.updateElement(h.elements[1], { x: 5000 });
      act(() =>
        h.app.api.setElementRenderOverrides(
          new Map([["outside", { offset: { x: -4900, y: 0 } }]]),
        ),
      );
      const { drawImage } = contextOf(sceneCanvas());
      drawImage.mockClear();
      expect(countDraws(() => zoomTo(0.9))).toBe(1);
      expect(
        drawImage.mock.calls.map(([source]: unknown[]) => source),
      ).toContain(elementWithCanvasCache.get(h.elements[1])!.canvas);
    });

    it("has an element in the overview where the host shows it", async () => {
      await setup();
      act(() =>
        h.app.api.setElementRenderOverrides(
          new Map([["outside", { offset: { x: 0, y: 1400 } }]]),
        ),
      );
      makeOverview();
      // the board is from 50 to 1650, and now also to 1650 down
      expect([overview().width, overview().height]).toEqual([1536, 1536]);
      expect(countDraws(() => zoomTo(0.4))).toBe(0);
    });

    it("draws only the view, and so sharp, for a GIF frame when the overview is ready", async () => {
      await setup();
      makeOverview();
      act(() => {
        h.app.viewport.panBy({ x: -10, y: 0 }, { isPanStep: true });
      });
      expect(sceneCanvas().style.transform).not.toBe("");
      expect(
        countDraws(() =>
          act(() => {
            h.app.imagePlaceholderUpdateEmitter.trigger("frame");
            vi.advanceTimersByTime(20);
          }),
        ),
      ).toBe(1);
      expect(sceneCanvas().style.transform).toBe("");
    });

    it.each([
      ["draws a small image", 300, 1],
      ["does not draw for a large image, a placeholder", 3000, 0],
    ])("%s that was never shown", async (_, size, draws) => {
      await setup();
      h.app.imageCache.set("new" as FileId, {
        image: createLoadedImage(size, size),
        blob: new Blob(),
        mimeType: "image/png",
      });
      API.setElements([
        ...h.elements,
        API.createElement({
          type: "image",
          id: "new",
          fileId: "new" as FileId,
          status: "saved",
          x: 900,
          y: 0,
          width: 100,
          height: 100,
        }),
      ]);
      makeOverview();
      expect(countDraws(() => zoomTo(0.7))).toBe(draws);
    });

    it("draws when the overview had no time for a shape at the edge", async () => {
      await setup();
      let time = 0;
      vi.spyOn(performance, "now").mockImplementation(() => (time += 100));
      API.updateElement(h.elements[0], { x: 120 });
      makeOverview();
      expect(overview().width).toBe(1536);
      // `outside` starts at 1500
      expect(countDraws(() => zoomTo(0.6))).toBe(0);
      expect(countDraws(() => zoomTo(0.5))).toBe(1);
    });
  });

  it("makes an overview of a strip that is thinner than a pixel", async () => {
    await setup();
    // 0.5 wide of the board is at the edge of the 8 views around the view
    API.setElements([
      API.createElement({
        type: "rectangle",
        x: 3649.5,
        y: -10_000,
        width: 20_000,
        height: 20_000,
      }),
    ]);
    makeOverview();
    expect(overview().width).toBe(1);
    expect(overview().height).toBeGreaterThan(1000);
  });

  it("draws during a zoom out past the overview of a very large board", async () => {
    await setup();
    API.setElements([
      ...h.elements,
      API.createElement({ type: "rectangle", id: "far", x: 20_000 }),
    ]);
    makeOverview();
    expect(countDraws(() => zoomTo(0.3))).toBe(0);
    expect(countDraws(() => zoomTo(0.1))).toBe(1);
  });

  it("does not make the overview while a pointer is down", async () => {
    await setup();
    API.setAppState({ cursorButton: "down" });
    makeOverview();
    expect(overview().width).toBe(0);
    API.setAppState({ cursorButton: "up" });
    makeOverview();
    expect(overview().width).toBeGreaterThan(0);
  });

  it("works after React's strict mode has mounted the editor twice", async () => {
    await setup({}, React.StrictMode);
    expect(sceneCanvas().width).toBe(800);
    expect(sceneCanvas().height).toBe(600);
    makeOverview();
    expect(wrapper().children).toHaveLength(3);
    expect(ground().style.width).toBe("800px");
    expect(overview().width).toBeGreaterThan(0);
    expect(countDraws(() => zoomTo(0.5))).toBe(0);
  });

  it("gives the eyedropper the color of the background", async () => {
    await setup({ autoFocus: true, handleKeyboardGlobally: true });
    vi.useRealTimers();
    const getColorAt = vi
      .spyOn(h.app.canvasLayers, "getColorAt")
      .mockReturnValue(new Uint8ClampedArray([255, 0, 0, 255]));
    Keyboard.keyPress(KEYS.I);
    const backdrop = await waitFor(() => {
      const element = document.querySelector(
        ".excalidraw-eye-dropper-backdrop",
      );
      expect(element).not.toBeNull();
      return element!;
    });
    fireEvent.pointerUp(backdrop, { clientX: 50, clientY: 60 });
    expect(getColorAt).toHaveBeenLastCalledWith(50, 60);
    expect(h.state.currentItemStrokeColor).toBe("#ff0000");
  });

  it("makes the overview without new bitmaps and without decoding an image", async () => {
    const canvases = collectCanvases();
    await setup();
    const image = createLoadedImage();
    h.app.imageCache.set("far" as FileId, {
      image,
      mimeType: "image/jpeg",
    });
    const far = API.createElement({
      type: "image",
      id: "far",
      fileId: "far" as FileId,
      status: "saved",
      x: 3000,
      width: 100,
      height: 100,
    });
    API.setElements([...h.elements, far]);
    const strokes = () => contextOf(sceneCanvas()).stroke.mock.calls.length;
    contextOf(sceneCanvas()).stroke.mockClear();
    makeOverview();
    expect(overview().width).toBe(1536);
    const sources = canvases
      // its context is watched, see `watchInk`
      .filter((canvas) => canvas !== GlobalTestState.interactiveCanvas)
      .flatMap((canvas) =>
        contextOf(canvas).drawImage.mock.calls.map(
          ([source]: unknown[]) => source,
        ),
      );
    expect(sources).toContain(
      elementWithCanvasCache.get(h.elements[0])!.canvas,
    );
    expect(sources).not.toContain(image);
    // the shape without a bitmap is not drawn on the scene
    expect(strokes()).toBe(0);
    for (const element of h.elements) {
      expect(elementWithCanvasCache.has(element)).toBe(element.id === "inside");
    }
    expect(FakeImageWorker.instances).toHaveLength(0);
  });

  it("draws many thumbnails in the overview in more than one go", async () => {
    await setup();
    const names = Array.from({ length: 60 }, (_, index) => `t${index}`);
    const thumbnails = names.map((name) => {
      const image = createLoadedImage(250, 188);
      h.app.imageCache.set(name as FileId, {
        image,
        mimeType: "image/jpeg",
        isPlaceholder: true,
      });
      return image;
    });
    API.setElements([
      ...h.elements,
      ...names.map((name, index) =>
        API.createElement({
          type: "image",
          id: name,
          fileId: name as FileId,
          status: "saved",
          x: 3000 + index * 20,
          width: 100,
          height: 75,
        }),
      ),
    ]);
    const { overview } = (h.app.canvasLayers as any).mounted;
    const { drawImage } = contextOf(overview.master);
    const countDrawn = () => {
      const sources = new Set(
        drawImage.mock.calls.map(([source]: unknown[]) => source),
      );
      drawImage.mockClear();
      return thumbnails.filter((thumbnail) => sources.has(thumbnail)).length;
    };
    countDrawn();
    makeOverview();
    expect(countDrawn()).toBe(40);
    expect(overview.isPartial).toBe(true);
    makeOverview();
    expect(countDrawn()).toBe(60);
    // and then it is ready
    expect(overview.isPartial).toBe(false);
    makeOverview();
    expect(countDrawn()).toBe(0);
  });

  describe("when no memory is left for a canvas", () => {
    const throwError = () => {
      throw new DOMException("no memory", "InvalidStateError");
    };

    it.each([
      ["draws again", 1],
      ["stops when that fails too", 100],
    ])("keeps the editor, and %s", async (_, failures) => {
      await setup();
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const freeWaiting = vi.spyOn(elementWithCanvasCache, "freeWaiting");
      const { clearRect } = contextOf(sceneCanvas());
      for (let index = 0; index < failures; index++) {
        clearRect.mockImplementationOnce(throwError);
      }
      clearRect.mockClear();
      act(() => {
        h.app.imagePlaceholderUpdateEmitter.trigger("content");
        vi.advanceTimersByTime(5000);
      });
      expect(clearRect).toHaveBeenCalledTimes(2);
      expect(freeWaiting).toHaveBeenCalledTimes(Math.min(failures, 2));
      expect(error).toHaveBeenCalledTimes(Math.min(failures, 2));
      expect(error).toHaveBeenCalledWith(expect.any(DOMException));
      expect(sceneCanvas().isConnected).toBe(true);
      clearRect.mockReset();
    });

    it("works without an overview", async () => {
      await setup();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      vi.spyOn(Overview.prototype, "build").mockImplementation(throwError);
      makeOverview();
      expect(warn).toHaveBeenCalledWith(expect.any(DOMException));
      expect(countDraws(() => zoomTo(0.5))).toBeGreaterThan(0);
    });
  });

  it("reads a color from all layers", async () => {
    await setup();
    makeOverview();
    zoomTo(2);
    const canvases = collectCanvases();
    h.app.canvasLayers.getColorAt(300, 200);
    // the background color, then the layers
    expect(contextOf(canvases[0]).fillRect).toHaveBeenCalledWith(0, 0, 1, 1);
    expect(contextOf(canvases[0]).drawImage.mock.calls).toEqual([
      [overview(), expect.any(Number), expect.any(Number), 1, 1, 0, 0, 1, 1],
      // where that point is in the drawing
      [sceneCanvas(), 150, 100, 1, 1, 0, 0, 1, 1],
    ]);
  });

  it("keeps the size of the canvases when a Suspense boundary hides the editor", async () => {
    let show = () => {};
    let isHidden = false;
    const shown = new Promise<void>((resolve) => {
      show = resolve;
    });
    const Panel = () => {
      if (isHidden) {
        throw shown;
      }
      return null;
    };
    let update = () => {};
    const Host = ({ children }: { children: React.ReactNode }) => {
      const [, setCount] = React.useState(0);
      update = () => setCount((count) => count + 1);
      return (
        <React.Suspense fallback={null}>
          {children}
          <Panel />
        </React.Suspense>
      );
    };
    // the editor measures itself again when it shows
    mockBoundingClientRect({ width: 800, height: 600 } as DOMRect);
    await setup({}, Host);
    const canvas = sceneCanvas();
    const isShown = () =>
      !document.querySelector<HTMLElement>(".excalidraw")!.style.display;
    expect([canvas.width, canvas.height]).toEqual([800, 600]);
    isHidden = true;
    act(() => update());
    expect(isShown()).toBe(false);
    isHidden = false;
    await act(async () => show());
    act(() => vi.advanceTimersByTime(1000));
    expect(isShown()).toBe(true);
    expect(sceneCanvas()).toBe(canvas);
    expect([canvas.width, canvas.height]).toEqual([800, 600]);
  });

  it("frees the canvases and the timer on unmount", async () => {
    await setup({ gridModeEnabled: true });
    makeOverview();
    API.updateElement(h.elements[0], { x: 120 });
    API.setAppState({ selectedElementIds: { [h.elements[0].id]: true } });
    const canvases = [
      grid()!,
      overview(),
      sceneCanvas(),
      h.app.interactiveCanvas!,
    ];
    for (const { width } of canvases) {
      expect(width).toBeGreaterThan(1);
    }
    const timers = vi.getTimerCount();
    unmountComponent();
    expect(canvases.map(({ width }) => width)).toEqual([0, 0, 0, 0]);
    expect(vi.getTimerCount()).toBeLessThan(timers);
    act(() => vi.advanceTimersByTime(1000));
    expect(canvases.map(({ width }) => width)).toEqual([0, 0, 0, 0]);
  });
});
