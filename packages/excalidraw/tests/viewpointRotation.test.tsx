import React from "react";
import { vi } from "vitest";

import type { ViewpointFlip } from "@excalidraw/common";
import type { Radians } from "@excalidraw/math";

import { Excalidraw } from "../index";
import { getNormalizedZoom } from "../scene";
import { getScrollBars } from "../scene/scrollbars";

import { API } from "./helpers/api";
import { Pointer } from "./helpers/ui";
import {
  mockBoundingClientRect,
  render,
  restoreOriginalGetBoundingClientRect,
  waitFor,
} from "./test-utils";

const { h } = window;

const WIDTH = 1200;
const HEIGHT = 800;
const ZOOM = 2;

const toRadians = (degrees: number) => ((degrees * Math.PI) / 180) as Radians;

const setup = async (
  view: { viewpointFlip?: ViewpointFlip; viewpointRotation?: Radians } = {},
  props: React.ComponentProps<typeof Excalidraw> = {},
) => {
  mockBoundingClientRect({
    width: WIDTH,
    height: HEIGHT,
    right: WIDTH,
    bottom: HEIGHT,
  });
  await render(
    <Excalidraw handleKeyboardGlobally renderScrollbars {...props} />,
  );
  await waitFor(() => expect(h.state.width).toBe(WIDTH));
  API.setAppState({
    zoom: { value: getNormalizedZoom(ZOOM) },
    scrollX: 25,
    scrollY: -30,
    viewpointFlip: { horizontal: false, vertical: false },
    viewpointRotation: 0 as Radians,
    ...view,
  });
};

afterEach(() => {
  vi.restoreAllMocks();
  Pointer.resetAll();
  restoreOriginalGetBoundingClientRect();
});

describe("MyOC regression: scrollbars", () => {
  it("hide while the view is turned", async () => {
    await setup();
    const getBars = () =>
      getScrollBars(
        new Map([
          ["a", API.createElement({ type: "rectangle", x: 5000, y: 5000 })],
        ]) as any,
        WIDTH,
        HEIGHT,
        h.state as any,
      );

    expect(getBars().horizontal).not.toBe(null);
    expect(getBars().vertical).not.toBe(null);
    for (const degrees of [30, 90, 180]) {
      API.setAppState({ viewpointRotation: toRadians(degrees) });
      expect(getBars()).toEqual({ horizontal: null, vertical: null });
    }
  });
});

describe("MyOC regression: onScrollChange", () => {
  it("also fires when the rotation or the flip of the view changes", async () => {
    const onScrollChange = vi.fn();
    await setup({}, { onScrollChange });
    onScrollChange.mockClear();

    API.setAppState({ viewpointRotation: toRadians(30) });
    expect(onScrollChange).toHaveBeenCalledTimes(1);
    API.setAppState({ viewpointFlip: { horizontal: true, vertical: false } });
    expect(onScrollChange).toHaveBeenCalledTimes(2);
    expect(onScrollChange).toHaveBeenLastCalledWith(25, -30, { value: ZOOM });

    API.setAppState({ viewModeEnabled: true });
    expect(onScrollChange).toHaveBeenCalledTimes(2);
  });
});
