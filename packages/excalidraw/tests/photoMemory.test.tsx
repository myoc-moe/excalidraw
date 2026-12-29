import React from "react";
import { vi } from "vitest";

import { MIME_TYPES } from "@excalidraw/common";
import {
  elementWithCanvasCache,
  IMAGE_CANVAS_MAX_PIXELS,
} from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import { Excalidraw } from "../index";
import { renderNewElementScene } from "../renderer/renderNewElementScene";

import { API } from "./helpers/api";
import { createLoadedImage } from "./helpers/fakeImageWorker";
import { GlobalTestState, render, unmountComponent } from "./test-utils";

import type { NormalizedZoomValue } from "../types";
import type { NewElementSceneRenderConfig } from "../scene/types";

const { h } = window;

// an iPad
vi.mock("@excalidraw/common", async (importOriginal) => {
  const module = await importOriginal<typeof import("@excalidraw/common")>();
  const { mockThrottleRAF } = await import("./helpers/mocks");
  return { ...module, isIOS: true, throttleRAF: mockThrottleRAF };
});

describe("MyOC regression: memory of photos on an iPad", () => {
  afterEach(() => {
    unmountComponent();
    vi.restoreAllMocks();
  });

  it.each([
    ["is smaller than the photo on screen, and drawn smoothly", 8, true],
    ["fits on the pixels of the screen at a low zoom", 1, false],
  ])("the canvas of a photo %s", async (_, zoom, isSmooth) => {
    await render(<Excalidraw />);
    API.setAppState({ width: 1000, height: 800, scrollX: 0, scrollY: 0 });
    h.app.imageCache.set("photo" as FileId, {
      image: createLoadedImage(),
      mimeType: MIME_TYPES.jpg,
    });
    const context = GlobalTestState.canvas.getContext("2d") as any;
    const smoothing: boolean[] = [];
    context.drawImage.mockImplementation(() =>
      smoothing.push(context.imageSmoothingEnabled),
    );
    API.setAppState({ zoom: { value: zoom as NormalizedZoomValue } });
    context.imageSmoothingEnabled = true;
    smoothing.length = 0;
    API.setElements([
      API.createElement({
        type: "image",
        fileId: "photo" as FileId,
        status: "saved",
        width: 800,
        height: 600,
      }),
    ]);
    const { canvas, scale } = elementWithCanvasCache.get(h.elements[0])!;
    const pixels = canvas.width * canvas.height;
    expect(pixels).toBeLessThanOrEqual(IMAGE_CANVAS_MAX_PIXELS!);
    if (isSmooth) {
      expect(pixels).toBeGreaterThan(IMAGE_CANVAS_MAX_PIXELS! * 0.99);
      expect(scale).toBeLessThan(zoom);
    } else {
      expect(scale).toBe(zoom);
    }
    expect(smoothing[smoothing.length - 1]).toBe(isSmooth);
    // not when the garbage collector runs
    unmountComponent();
    expect(canvas.width).toBe(0);
  });

  it("frees the canvases of an editor that gets another environment, and at its end", async () => {
    const createEnvironment = () => ({
      createCanvas: () => document.createElement("canvas"),
      createImage: () => new Image(),
      createPath: (path: string) => new Path2D(path),
      document,
    });
    const release = vi.spyOn(elementWithCanvasCache, "release");
    const [first, second] = [createEnvironment(), createEnvironment()];
    const { rerender } = await render(<Excalidraw renderEnvironment={first} />);
    release.mockClear();
    rerender(<Excalidraw renderEnvironment={second} />);
    expect(release.mock.calls).toEqual([[first]]);
    unmountComponent();
    expect(release.mock.calls).toEqual([[first], [second]]);
  });

  it("a new element that cannot be drawn does not throw, and leaves no clip", () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d") as any;
    const element = API.createElement({ type: "rectangle", width: 50 });
    const elements = new Map([[element.id, element]]);
    renderNewElementScene({
      canvas,
      newElement: element,
      elementsMap: elements,
      allElementsMap: elements,
      scale: 1,
      appState: { ...h.state, zoom: { value: 1 } },
      renderConfig: {
        scale: 1,
        isExporting: false,
        imageCache: new Map(),
        elementsPendingErasure: new Set(),
        renderEnvironment: {
          createCanvas: () => {
            throw new DOMException("no memory", "InvalidStateError");
          },
        },
      },
    } as unknown as NewElementSceneRenderConfig);
    expect(error).toHaveBeenCalledWith(expect.any(DOMException));
    expect(context.save).toHaveBeenCalled();
    expect(context.restore.mock.calls.length).toBe(
      context.save.mock.calls.length,
    );
  });
});
