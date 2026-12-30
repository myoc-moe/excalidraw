import { CODES, KEYS, normalizeViewRotation } from "@excalidraw/common";
import { CaptureUpdateAction } from "@excalidraw/element";

import type { Radians } from "@excalidraw/math";

import { register } from "./register";

import type { AppState } from "../types";

const toggleViewpointFlip = (
  appState: Readonly<AppState>,
  axis: "horizontal" | "vertical",
) => ({
  appState: {
    viewpointFlip: {
      ...appState.viewpointFlip,
      [axis]: !appState.viewpointFlip[axis],
    },
    // the flip mirrors the screen, so a turned view turns the other way
    viewpointRotation: normalizeViewRotation(
      -appState.viewpointRotation as Radians,
    ),
  },
  captureUpdate: CaptureUpdateAction.NEVER,
});

export const actionFlipViewpointHorizontal = register({
  name: "flipViewpointHorizontal",
  label: "labels.flipViewpointHorizontal",
  viewMode: true,
  perform: (_elements, appState) => toggleViewpointFlip(appState, "horizontal"),
  checked: (appState) => appState.viewpointFlip.horizontal,
  keyTest: (event) =>
    !event[KEYS.CTRL_OR_CMD] &&
    !event.altKey &&
    event.shiftKey &&
    event.code === CODES.R,
});

export const actionFlipViewpointVertical = register({
  name: "flipViewpointVertical",
  label: "labels.flipViewpointVertical",
  viewMode: true,
  perform: (_elements, appState) => toggleViewpointFlip(appState, "vertical"),
  checked: (appState) => appState.viewpointFlip.vertical,
  keyTest: (event) =>
    !event[KEYS.CTRL_OR_CMD] &&
    event.altKey &&
    event.shiftKey &&
    event.code === CODES.R,
});
