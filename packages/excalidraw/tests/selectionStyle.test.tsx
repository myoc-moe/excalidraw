import React from "react";
import { vi } from "vitest";

import { Excalidraw } from "../index";
import {
  DEFAULT_SELECTION_STYLE,
  getSelectionStyle,
} from "../renderer/helpers";

import { API } from "./helpers/api";
import { act, GlobalTestState, render, waitFor } from "./test-utils";

import type { NormalizedZoomValue } from "../types";

// MyOC regression: the local selection border reads its width, gap and ring
// from the `--color-selection-*` CSS variables. With none set it must look as
// before (one 1px stroke at the old padding). The tests spy on the mocked 2D
// context of the interactive canvas.

const { h } = window;

type StrokeCall = {
  x: number;
  y: number;
  width: number;
  height: number;
  lineWidth: number;
  strokeStyle: string;
  dashed: boolean;
};

const SELECTION_VARIABLES = {
  "--color-selection": "#ffcc00",
  "--color-selection-width": "2px",
  "--color-selection-offset": "2",
  // the mocked context drops colours it can not parse (the
  // `rgb(r g b / a)` form), so the render tests use a hex colour
  "--color-selection-ring": "#1c1e20",
  "--color-selection-ring-width": "2px",
};

const setVariables = (
  element: HTMLElement,
  variables: Record<string, string>,
) => {
  for (const [name, value] of Object.entries(variables)) {
    element.style.setProperty(name, value);
  }
};

const getContainer = () => document.querySelector<HTMLElement>(".excalidraw")!;

/** records each `strokeRect` of the interactive canvas with its context state */
const spyStrokeRect = () => {
  const context = GlobalTestState.interactiveCanvas.getContext("2d")!;
  const calls: StrokeCall[] = [];
  const strokeRect = vi
    .spyOn(context, "strokeRect")
    .mockImplementation(function (
      this: CanvasRenderingContext2D,
      x: number,
      y: number,
      width: number,
      height: number,
    ) {
      calls.push({
        x,
        y,
        width,
        height,
        lineWidth: this.lineWidth,
        strokeStyle: String(this.strokeStyle),
        dashed: this.getLineDash().length > 0,
      });
    });
  return { calls, strokeRect };
};

/** renders the interactive scene again and returns the `strokeRect` calls of
 *  boxes larger than the transform handles */
const renderBorders = async (update: () => void) => {
  const { calls, strokeRect } = spyStrokeRect();
  act(update);
  await waitFor(() => {
    expect(calls.some((call) => call.width > 30)).toBe(true);
  });
  strokeRect.mockRestore();
  return calls.filter((call) => call.width > 30);
};

describe("getSelectionStyle", () => {
  it("returns the defaults with no element", () => {
    expect(getSelectionStyle(null)).toEqual(DEFAULT_SELECTION_STYLE);
    expect(getSelectionStyle(undefined)).toEqual(DEFAULT_SELECTION_STYLE);
  });

  it("returns the defaults when no variable is set", () => {
    const element = document.createElement("div");
    document.body.appendChild(element);
    expect(getSelectionStyle(element)).toEqual({
      width: 1,
      offset: undefined,
      ringColor: undefined,
      ringWidth: 0,
    });
    element.remove();
  });

  it("parses px values and the ring colour", () => {
    const element = document.createElement("div");
    document.body.appendChild(element);
    setVariables(element, {
      "--color-selection-width": "1.5px",
      "--color-selection-offset": " 2 ",
      "--color-selection-ring": "rgb(12 13 14 / .85)",
      "--color-selection-ring-width": "2px",
    });
    expect(getSelectionStyle(element)).toEqual({
      width: 1.5,
      offset: 2,
      ringColor: "rgb(12 13 14 / .85)",
      ringWidth: 2,
    });
    element.remove();
  });

  it("returns the defaults for values that are not valid", () => {
    const element = document.createElement("div");
    document.body.appendChild(element);
    setVariables(element, {
      "--color-selection-width": "0",
      "--color-selection-offset": "-2px",
      "--color-selection-ring": "not-a-colour",
      "--color-selection-ring-width": "2em",
    });
    expect(getSelectionStyle(element)).toEqual(DEFAULT_SELECTION_STYLE);

    setVariables(element, {
      "--color-selection-width": "wide",
      "--color-selection-offset": "1e3",
      "--color-selection-ring-width": "px",
    });
    expect(getSelectionStyle(element)).toEqual(DEFAULT_SELECTION_STYLE);
    element.remove();
  });
});

describe("selection border style", () => {
  beforeEach(async () => {
    await render(<Excalidraw />);
    API.setAppState({ width: 800, height: 600 });
  });

  const rectangle = () =>
    API.createElement({
      type: "rectangle",
      x: 100,
      y: 100,
      width: 100,
      height: 50,
    });

  const image = () =>
    API.createElement({
      type: "image",
      x: 100,
      y: 100,
      width: 100,
      height: 50,
    });

  it("draws one 1px stroke at the old padding with no variable set", async () => {
    const element = rectangle();
    API.setElements([element]);
    const borders = await renderBorders(() => {
      API.setSelectedElements([element]);
    });
    expect(borders).toEqual([
      {
        x: -54,
        y: -29,
        width: 108,
        height: 58,
        lineWidth: 1,
        strokeStyle: expect.any(String),
        dashed: false,
      },
    ]);
  });

  it("draws an image border with no gap with no variable set", async () => {
    const element = image();
    API.setElements([element]);
    const borders = await renderBorders(() => {
      API.setSelectedElements([element]);
    });
    expect(borders).toEqual([
      expect.objectContaining({
        x: -50,
        y: -25,
        width: 100,
        height: 50,
        lineWidth: 1,
        dashed: false,
      }),
    ]);
  });

  it.each([
    ["rectangle", rectangle],
    ["image", image],
  ])(
    "strokes the ring and then the outline of a selected %s",
    async (_, create) => {
      setVariables(getContainer(), SELECTION_VARIABLES);
      const element = create();
      API.setElements([element]);
      const borders = await renderBorders(() => {
        API.setSelectedElements([element]);
      });
      expect(borders).toEqual([
        // ring: 2px, centred 1px outside the box
        {
          x: -51,
          y: -26,
          width: 102,
          height: 52,
          lineWidth: 2,
          strokeStyle: "#1c1e20",
          dashed: false,
        },
        // outline: 2px, inner edge 2px from the box, so centred 3px outside
        {
          x: -53,
          y: -28,
          width: 106,
          height: 56,
          lineWidth: 2,
          strokeStyle: "#ffcc00",
          dashed: false,
        },
      ]);
    },
  );

  it("divides the widths and the offset by zoom", async () => {
    setVariables(getContainer(), SELECTION_VARIABLES);
    const element = rectangle();
    API.setElements([element]);
    const borders = await renderBorders(() => {
      API.setAppState({ zoom: { value: 2 as NormalizedZoomValue } });
      API.setSelectedElements([element]);
    });
    expect(borders).toEqual([
      expect.objectContaining({
        x: -50.5,
        y: -25.5,
        width: 101,
        height: 51,
        lineWidth: 1,
      }),
      expect.objectContaining({
        x: -51.5,
        y: -26.5,
        width: 103,
        height: 53,
        lineWidth: 1,
      }),
    ]);
  });

  it("styles each element of a multi-selection", async () => {
    setVariables(getContainer(), SELECTION_VARIABLES);
    const first = rectangle();
    const second = API.createElement({
      type: "rectangle",
      x: 300,
      y: 100,
      width: 100,
      height: 50,
    });
    API.setElements([first, second]);
    const borders = await renderBorders(() => {
      API.setSelectedElements([first, second]);
    });
    const elementBorders = borders.filter((border) => !border.dashed);
    expect(elementBorders.map((border) => border.lineWidth)).toEqual([
      2, 2, 2, 2,
    ]);
    expect(
      elementBorders.filter((border) => border.strokeStyle === "#1c1e20"),
    ).toHaveLength(2);
  });

  it("does not style a locked element", async () => {
    setVariables(getContainer(), SELECTION_VARIABLES);
    const element = API.createElement({
      type: "rectangle",
      x: 100,
      y: 100,
      width: 100,
      height: 50,
      locked: true,
    });
    API.setElements([element]);
    const borders = await renderBorders(() => {
      API.setSelectedElements([element]);
    });
    expect(borders).toEqual([
      expect.objectContaining({
        x: -54,
        y: -29,
        width: 108,
        height: 58,
        lineWidth: 1,
        dashed: true,
      }),
    ]);
  });

  it("does not style a remote collaborator's selection", async () => {
    setVariables(getContainer(), SELECTION_VARIABLES);
    const element = rectangle();
    API.setElements([element]);
    const borders = await renderBorders(() => {
      API.setAppState({
        collaborators: new Map([
          [
            "socket-1" as any,
            { selectedElementIds: { [element.id]: true }, username: "remote" },
          ],
        ]),
      });
      API.setSelectedElements([element]);
    });
    expect(borders.length).toBeGreaterThan(0);
    for (const border of borders) {
      expect(border).toEqual(
        expect.objectContaining({
          x: -54,
          y: -29,
          width: 108,
          height: 58,
          lineWidth: 1,
          dashed: true,
        }),
      );
    }
  });

  it("does not style a group box", async () => {
    setVariables(getContainer(), SELECTION_VARIABLES);
    const first = API.createElement({
      type: "rectangle",
      x: 100,
      y: 100,
      width: 100,
      height: 50,
      groupIds: ["group-1"],
    });
    const second = API.createElement({
      type: "rectangle",
      x: 300,
      y: 100,
      width: 100,
      height: 50,
      groupIds: ["group-1"],
    });
    API.setElements([first, second]);
    const borders = await renderBorders(() => {
      API.setAppState({
        selectedElementIds: { [first.id]: true, [second.id]: true },
        selectedGroupIds: { "group-1": true },
      });
    });
    const groupBorders = borders.filter((border) => border.width > 250);
    expect(groupBorders.length).toBeGreaterThan(0);
    for (const border of groupBorders) {
      expect(border).toEqual(
        expect.objectContaining({
          width: 308,
          height: 58,
          lineWidth: 1,
          dashed: true,
        }),
      );
    }
    expect(
      borders.filter((border) => border.strokeStyle === "#1c1e20"),
    ).toHaveLength(0);
  });

  it("does not change the transform handles", async () => {
    const element = rectangle();
    API.setElements([element]);

    const context = GlobalTestState.interactiveCanvas.getContext("2d")!;
    const recordHandles = async (update: () => void) => {
      // the handles are circles, round rects (when the context has them)
      // or small stroked rects
      const roundRect = context.roundRect
        ? vi.spyOn(context as Required<CanvasRenderingContext2D>, "roundRect")
        : null;
      const arc = vi.spyOn(context, "arc");
      const { calls: rects, strokeRect } = spyStrokeRect();
      act(update);
      await waitFor(() => {
        expect(rects.some((call) => call.width > 30)).toBe(true);
      });
      const result = {
        roundRect: roundRect?.mock.calls.map((call) => [...call]) ?? [],
        arc: arc.mock.calls.map((call) => [...call]),
        rects: rects.filter((call) => call.width <= 30),
      };
      roundRect?.mockRestore();
      arc.mockRestore();
      strokeRect.mockRestore();
      expect(
        result.roundRect.length + result.arc.length + result.rects.length,
      ).toBeGreaterThan(0);
      return result;
    };

    const before = await recordHandles(() => {
      API.setSelectedElements([element]);
    });
    const after = await recordHandles(() => {
      setVariables(getContainer(), SELECTION_VARIABLES);
      API.setAppState({ selectedElementIds: {} });
      API.setSelectedElements([element]);
    });
    expect(after).toEqual(before);
    expect(h.state.selectedElementIds[element.id]).toBe(true);
  });
});
