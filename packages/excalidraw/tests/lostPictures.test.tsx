import React from "react";
import { vi } from "vitest";

import { MIME_TYPES } from "@excalidraw/common";
import { elementWithCanvasCache } from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";
import type { MockInstance } from "vitest";

import { Excalidraw } from "../index";
import {
  ImageWorkerLimit,
  imageWorkerLimit,
} from "../renderer/imageWorkerLimit";
import { PictureCheck } from "../renderer/lostPictures";

import { API } from "./helpers/api";
import { createLoadedImage, FakeImageWorker } from "./helpers/fakeImageWorker";
import { act, render, unmountComponent } from "./test-utils";

const { h } = window;

const device = vi.hoisted(() => ({ isIOS: true, isAndroid: false }));

vi.mock("@excalidraw/common", async (importOriginal) => {
  const module = await importOriginal<typeof import("@excalidraw/common")>();
  const { mockThrottleRAF } = await import("./helpers/mocks");
  return {
    ...module,
    isChrome: true,
    throttleRAF: mockThrottleRAF,
    get isIOS() {
      return device.isIOS;
    },
    get isAndroid() {
      return device.isAndroid;
    },
  };
});

describe("MyOC regression: pictures that the browser has emptied", () => {
  type Found = ReturnType<PictureCheck["find"]>;
  const NONE: Found = { checked: 2, empty: [], isAll: false };
  const ALL: Found = { ...NONE, isAll: true };
  let find: MockInstance<PictureCheck["find"]>;
  const onPicturesLost = vi.fn();

  const entryOf = (index: number) =>
    elementWithCanvasCache.get(h.elements[index]);
  const finishWorkers = () => {
    while (FakeImageWorker.busy.length) {
      FakeImageWorker.busy[0].finish();
    }
  };
  /** until the pictures are sharp, and were looked at */
  const rest = () => {
    for (let step = 0; step < 8; step++) {
      finishWorkers();
      act(() => vi.advanceTimersByTime(200));
    }
  };
  const setVisibility = (visibility: DocumentVisibilityState) => {
    vi.spyOn(document, "visibilityState", "get").mockReturnValue(visibility);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
  };

  const setup = async () => {
    FakeImageWorker.install();
    find = vi.spyOn(PictureCheck.prototype, "find").mockReturnValue(NONE);
    await render(<Excalidraw onPicturesLost={onPicturesLost} />);
    vi.useFakeTimers();
    API.setAppState({ width: 1000, height: 800, scrollX: 0, scrollY: 0 });
    for (const id of ["a", "b"]) {
      h.app.imageCache.set(id as FileId, {
        image: createLoadedImage(),
        mimeType: MIME_TYPES.png,
        blob: new Blob([id]),
      });
    }
    API.setElements(
      ["a", "b"].map((id, index) =>
        API.createElement({
          type: "image",
          id,
          fileId: id as FileId,
          status: "saved",
          x: index * 400,
          width: 300,
          height: 200,
        }),
      ),
    );
    rest();
    expect(entryOf(0)).toBeDefined();
  };

  beforeEach(() => {
    Object.assign(device, { isIOS: true, isAndroid: false });
    onPicturesLost.mockClear();
  });

  afterEach(() => {
    vi.useRealTimers();
    unmountComponent();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    Object.assign(imageWorkerLimit, new ImageWorkerLimit());
  });

  it("draws them again from the files, and tells the host", async () => {
    await setup();
    const before = [entryOf(0)!, entryOf(1)!];
    FakeImageWorker.instances = [];
    find.mockReturnValueOnce(ALL);
    API.setAppState({ scrollX: 5 });
    rest();
    // the copies of the workers are lost too
    expect(FakeImageWorker.instances).toHaveLength(2);
    expect(onPicturesLost.mock.calls).toEqual([
      [{ images: 2, emptyImages: 0, isAll: true }],
    ]);
    before.forEach((entry, index) => {
      expect(entry.canvas.width).toBe(0);
      expect(entryOf(index)).toBeDefined();
      expect(entryOf(index)).not.toBe(entry);
    });
    expect(h.app.zoomRedraw.hasPending()).toBe(false);
    // one image at a time from now on
    expect(imageWorkerLimit.get()).toBe(1);
  });

  it("does nothing while nothing is lost", async () => {
    await setup();
    const entry = entryOf(0);
    API.setAppState({ scrollX: 5 });
    rest();
    expect(find).toHaveBeenCalled();
    expect(entryOf(0)).toBe(entry);
    expect(onPicturesLost).not.toHaveBeenCalled();
  });

  it("does not take a transparent image for a lost one again and again", async () => {
    await setup();
    find.mockImplementation(((entries: Found["empty"]) => ({
      checked: entries.length,
      empty: entries.filter(({ element }) => element.id === "a"),
      isAll: false,
    })) as any);
    for (let scrollX = 1; scrollX < 5; scrollX++) {
      API.setAppState({ scrollX });
      rest();
    }
    expect(onPicturesLost).toHaveBeenCalledTimes(1);
  });

  it("slows down when the pictures are lost each time, and goes on later", async () => {
    await setup();
    find.mockReturnValue(ALL);
    API.setAppState({ scrollX: 5 });
    for (let index = 0; index < 5; index++) {
      rest();
    }
    expect(onPicturesLost).toHaveBeenCalledTimes(3);
    act(() => vi.advanceTimersByTime(61_000));
    rest();
    expect(onPicturesLost.mock.calls.length).toBeGreaterThan(3);
  });

  it("looks at them on the way back to the page", async () => {
    await setup();
    const { canvas } = entryOf(0)!;
    setVisibility("hidden");
    // what the screen shows stays
    expect(entryOf(0)!.canvas).toBe(canvas);
    expect(canvas.width).toBeGreaterThan(0);
    find.mockReturnValueOnce(ALL);
    setVisibility("visible");
    expect(onPicturesLost).toHaveBeenCalledTimes(1);
    rest();
    expect(entryOf(0)!.canvas).not.toBe(canvas);
  });

  it.each([
    ["Android", { isIOS: false, isAndroid: true }, 1],
    ["a computer", { isIOS: false, isAndroid: false }, 0],
  ])("frees memory in the background on %s", async (_, options, calls) => {
    Object.assign(device, options);
    await setup();
    const freeUnseen = vi.spyOn(elementWithCanvasCache, "freeUnseen");
    setVisibility("hidden");
    expect(freeUnseen).toHaveBeenCalledTimes(calls);
    setVisibility("visible");
    rest();
    expect(find).not.toHaveBeenCalled();
    expect(entryOf(0)).toBeDefined();
  });

  it("stops with the editor", async () => {
    await setup();
    API.setAppState({ scrollX: 5 });
    find.mockClear();
    unmountComponent();
    act(() => vi.advanceTimersByTime(2000));
    setVisibility("hidden");
    setVisibility("visible");
    expect(find).not.toHaveBeenCalled();
  });
});
