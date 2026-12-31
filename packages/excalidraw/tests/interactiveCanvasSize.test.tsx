import React from "react";
import { vi } from "vitest";

import { getSelectedElements } from "@excalidraw/element";
import { pointFrom } from "@excalidraw/math";

import { Excalidraw } from "../index";
import { DEFAULT_SELECTION_STYLE } from "../renderer/helpers";
import {
  FREE_INTERACTIVE_CANVAS_DELAY,
  renderInteractiveScene,
} from "../renderer/interactiveScene";

import { API } from "./helpers/api";
import { Pointer } from "./helpers/ui";
import { getBackend, useFakeWebGL } from "./helpers/webgl";
import { act, GlobalTestState, render, unmountComponent } from "./test-utils";

const { h } = window;

const FULL = [1000, 800];
const SMALL = [1, 1];

const canvasOf = (container: ParentNode = document) =>
  container.querySelector<HTMLCanvasElement>("canvas.interactive")!;
const sizeOf = (canvas = canvasOf()) => [canvas.width, canvas.height];

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

const addRectangle = () => {
  const rectangle = API.createElement({
    type: "rectangle",
    x: 100,
    y: 100,
    width: 200,
    height: 150,
    backgroundColor: "#ff0000",
  });
  API.setElements([rectangle]);
  return rectangle;
};

/** the size of the canvas at each stroke and fill that it gets */
const watchDraws = (canvas = canvasOf()) => {
  const sizes: number[][] = [];
  const context = canvas.getContext("2d")!;
  for (const name of ["stroke", "strokeRect", "fill", "fillRect"] as const) {
    const draw = context[name] as (...args: unknown[]) => void;
    (context as any)[name] = (...args: unknown[]) => {
      sizes.push(sizeOf(canvas));
      draw.apply(context, args);
    };
  }
  return sizes;
};

describe("MyOC: the interactive canvas takes no memory while it is empty", () => {
  useFakeWebGL();

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  });

  afterEach(() => {
    unmountComponent();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  describe.each(["canvas", "webgl"] as const)("renderer: %s", (renderer) => {
    const setup = async () => {
      await render(<Excalidraw renderer={renderer} />);
      expect(!!getBackend()).toBe(renderer === "webgl");
      return addRectangle();
    };

    it("is small from the start, with the CSS size of the view", async () => {
      await setup();
      expect(sizeOf()).toEqual(SMALL);
      expect(canvasOf().style.width).toBe("1000px");
      expect(canvasOf().style.height).toBe("800px");
    });

    it("has its full size as soon as something is drawn", async () => {
      const rectangle = await setup();
      expect(sizeOf()).toEqual(SMALL);
      const draws = watchDraws();
      API.setSelectedElements([rectangle]);
      // no timer ran
      expect(sizeOf()).toEqual(FULL);
      // and it is not drawn on the small canvas first
      expect(draws.length).toBeGreaterThan(0);
      expect(new Set(draws.map(String))).toEqual(new Set([String(FULL)]));
    });

    it("gives the memory back a while after the last draw", async () => {
      const rectangle = await setup();
      API.setSelectedElements([rectangle]);
      wait(10 * FREE_INTERACTIVE_CANVAS_DELAY);
      expect(sizeOf()).toEqual(FULL);

      API.clearSelection();
      wait(FREE_INTERACTIVE_CANVAS_DELAY - 1);
      expect(sizeOf()).toEqual(FULL);
      wait(1);
      expect(sizeOf()).toEqual(SMALL);

      API.setSelectedElements([rectangle]);
      expect(sizeOf()).toEqual(FULL);
    });

    it("keeps its size through a quick deselect and select", async () => {
      const rectangle = await setup();
      API.setSelectedElements([rectangle]);
      for (let index = 0; index < 5; index++) {
        API.clearSelection();
        wait(FREE_INTERACTIVE_CANVAS_DELAY / 2);
        API.setSelectedElements([rectangle]);
        wait(FREE_INTERACTIVE_CANVAS_DELAY / 2);
        expect(sizeOf()).toEqual(FULL);
      }
    });

    it("selects with the pointer while it is small", async () => {
      const rectangle = await setup();
      expect(sizeOf()).toEqual(SMALL);
      new Pointer("mouse").clickAt(150, 150);
      expect(getSelectedElements(h.elements, h.state)).toEqual([
        expect.objectContaining({ id: rectangle.id }),
      ]);
      expect(sizeOf()).toEqual(FULL);
    });

    it("stays small while the view moves with a selection that draws nothing", async () => {
      await setup();
      const line = API.createElement({
        type: "line",
        x: 100,
        y: 100,
        width: 200,
        height: 150,
        points: [pointFrom(0, 0), pointFrom(200, 150)],
        locked: true,
      });
      API.setElements([line]);
      API.setSelectedElements([line]);
      wait(FREE_INTERACTIVE_CANVAS_DELAY);
      expect(sizeOf()).toEqual(SMALL);
      for (let step = 1; step < 5; step++) {
        API.setAppState({ scrollX: step * 20 });
        expect(sizeOf()).toEqual(SMALL);
      }
      // it shows as soon as there is something to draw
      API.setElements([{ ...line, locked: false }]);
      expect(sizeOf()).toEqual(FULL);
    });

    it("stays small while the empty view moves", async () => {
      await setup();
      for (let step = 0; step < 5; step++) {
        API.setAppState({ scrollX: step * 20 });
        expect(sizeOf()).toEqual(SMALL);
      }
    });
  });

  const resizeView = (width: number, height: number) =>
    API.setAppState({ width, height });

  it("follows the size of the view and the pixel ratio", async () => {
    await render(<Excalidraw />);
    const rectangle = addRectangle();
    resizeView(600, 500);
    expect(sizeOf()).toEqual(SMALL);

    API.setSelectedElements([rectangle]);
    expect(sizeOf()).toEqual([600, 500]);
    resizeView(700, 400);
    expect(sizeOf()).toEqual([700, 400]);

    vi.stubGlobal("devicePixelRatio", 1.25);
    resizeView(701, 401);
    // whole px, as the browser does it
    expect(sizeOf()).toEqual([876, 501]);

    // an empty one does not take memory for a new size
    API.clearSelection();
    expect(sizeOf()).toEqual([876, 501]);
    resizeView(800, 600);
    expect(sizeOf()).toEqual(SMALL);
  });

  it("places the scrollbars by the size of the view", async () => {
    const onRender = vi.fn();
    await render(<Excalidraw renderScrollbars />);
    addRectangle();
    // far enough out of the view
    API.setAppState({ scrollX: -900 });
    expect(sizeOf()).toEqual(FULL);
    API.setAppState({ scrollX: 0 });
    wait(FREE_INTERACTIVE_CANVAS_DELAY);
    expect(sizeOf()).toEqual(SMALL);

    const draws = watchDraws();
    API.setAppState({ scrollX: -900 });
    expect(draws.at(-1)).toEqual(FULL);
    renderInteractiveScene({
      app: h.app,
      canvas: canvasOf(),
      elementsMap: h.app.scene.getNonDeletedElementsMap() as any,
      visibleElements: [],
      selectedElements: [],
      allElementsMap: h.app.scene.getNonDeletedElementsMap(),
      scale: 1,
      appState: h.state,
      renderConfig: {
        remotePointerViewportCoords: new Map(),
        remotePointerButton: new Map(),
        remoteSelectedElementIds: new Map(),
        remotePointerUsernames: new Map(),
        remotePointerUserStates: new Map(),
        selectionColor: "#000",
        selectionStyle: DEFAULT_SELECTION_STYLE,
        renderScrollbars: true,
        lastViewportPosition: { x: 0, y: 0 },
      },
      editorInterface: h.app.editorInterface,
      callback: onRender,
      deltaTime: 0,
    });
    expect(onRender).toHaveBeenCalledTimes(1);
    const { horizontal } = onRender.mock.calls[0][0].scrollBars;
    expect(horizontal.y).toBeGreaterThan(700);
  });

  it("works in view mode", async () => {
    await render(<Excalidraw viewModeEnabled />);
    const rectangle = addRectangle();
    expect(sizeOf()).toEqual(SMALL);
    API.setAppState({ elementsToHighlight: [rectangle] });
    expect(sizeOf()).toEqual(FULL);
    API.setAppState({ elementsToHighlight: null });
    wait(FREE_INTERACTIVE_CANVAS_DELAY);
    expect(sizeOf()).toEqual(SMALL);
  });

  it("is on its own for each editor of a page", async () => {
    await render(
      <>
        <div id="first">
          <Excalidraw />
        </div>
        <div id="second">
          <Excalidraw />
        </div>
      </>,
    );
    const first = canvasOf(document.querySelector("#first")!);
    const second = canvasOf(document.querySelector("#second")!);
    const own = h.app.interactiveCanvas;
    expect([first, second]).toContain(own);
    const other = own === first ? second : first;

    API.setSelectedElements([addRectangle()]);
    expect(sizeOf(own!)).toEqual(FULL);
    expect(sizeOf(other)).toEqual(SMALL);
  });

  it("works in strict mode", async () => {
    await render(
      <React.StrictMode>
        <Excalidraw />
      </React.StrictMode>,
    );
    API.setSelectedElements([addRectangle()]);
    expect(sizeOf()).toEqual(FULL);
    API.clearSelection();
    wait(FREE_INTERACTIVE_CANVAS_DELAY);
    expect(sizeOf()).toEqual(SMALL);
  });

  it("leaves no timer behind after an unmount", async () => {
    await render(<Excalidraw />);
    API.setSelectedElements([addRectangle()]);
    API.clearSelection();
    const canvas = GlobalTestState.interactiveCanvas;
    unmountComponent();
    // the unmount frees it; the timer would make it 1 x 1 px again
    expect(sizeOf(canvas)).toEqual([0, 0]);
    vi.advanceTimersByTime(10 * FREE_INTERACTIVE_CANVAS_DELAY);
    expect(sizeOf(canvas)).toEqual([0, 0]);
  });
});
