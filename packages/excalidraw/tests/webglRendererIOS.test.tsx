import React from "react";
import { act, waitFor } from "@testing-library/react";
import { vi } from "vitest";

import { MIME_TYPES } from "@excalidraw/common";
import { gifFrames } from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import { Excalidraw } from "../index";
import { lossGuard } from "../renderer/webgl/lossGuard";

import { API } from "./helpers/api";
import {
  addPhoto,
  FakeWorker,
  getBackend,
  settle,
  useFakeWebGL,
} from "./helpers/webgl";
import { render, unmountComponent } from "./test-utils";

vi.mock("@excalidraw/common", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@excalidraw/common")>()),
  isIOS: true,
}));

const { h } = window;
const MB = 1024 * 1024;

const lose = () =>
  getBackend()!.canvas.dispatchEvent(new Event("webglcontextlost"));
const restore = () =>
  getBackend()!.canvas.dispatchEvent(new Event("webglcontextrestored"));
const getJobs = (type: string) =>
  FakeWorker.jobs.filter((job) => job.type === type);
const getGifLimit = () => (gifFrames as any).limit;

describe("MyOC: the WebGL renderer on an iPad", () => {
  useFakeWebGL();

  beforeEach(() => {
    Object.assign(lossGuard, {
      share: 1,
      lastLoss: -Infinity,
      shownAt: -Infinity,
      calmUntil: -Infinity,
      last: { time: -Infinity, mustStop: false },
      isWaiting: false,
    });
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  });

  it("takes less after a loss, and lets large pictures wait", async () => {
    await render(<Excalidraw renderer="webgl" />);
    addPhoto("photo");
    await settle();
    const { images, atlas } = getBackend() as any;
    expect(images.maxBytes).toBe(64 * MB);
    expect(atlas.maxPages).toBe(2);
    expect(getGifLimit()).toBe(48 * MB);

    FakeWorker.jobs = [];
    lose();
    restore();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(images.maxBytes).toBe(32 * MB);
    expect(getGifLimit()).toBe(32 * MB);
    expect(getJobs("decode")).toEqual([]);
    expect(getJobs("prepare")).toEqual([]);
    // until the device had time
    (lossGuard as any).calmUntil = performance.now();
    (getBackend() as any).schedule();
    await waitFor(() =>
      expect(
        getJobs("decode").length + getJobs("prepare").length,
      ).toBeGreaterThan(0),
    );
  });

  it("goes back to Canvas 2D at the second loss", async () => {
    const onRendererFallback = vi.fn();
    await render(
      <Excalidraw renderer="webgl" onRendererFallback={onRendererFallback} />,
    );
    lose();
    restore();
    expect(onRendererFallback).not.toHaveBeenCalled();
    // not the same one
    (lossGuard as any).last.time -= 5000;
    lose();
    await waitFor(() => expect(getBackend()).toBe(null));
    expect(onRendererFallback).toHaveBeenCalledTimes(1);
    // GIFs still play there
    expect(getGifLimit()).toBe(48 * MB);
  });

  it("gives the frames of GIFs their limit back, with the last editor", async () => {
    await render(
      <>
        <Excalidraw renderer="webgl" />
        <Excalidraw renderer="webgl" />
      </>,
    );
    await waitFor(() => expect(getGifLimit()).toBe(48 * MB));
    unmountComponent();
    expect(getGifLimit()).toBe(96 * MB);
  });

  it("takes the medium copies of the host, and no copy of its own", async () => {
    const copy = new Blob(["copy"], { type: MIME_TYPES.jpg });
    const read = vi.fn(async () => copy);
    const mediumImages = { maxSide: 1600, read };
    await render(<Excalidraw renderer="webgl" mediumImages={mediumImages} />);
    addPhoto("photo");
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(read).toHaveBeenCalledTimes(1);
    expect(getJobs("prepare")).toEqual([]);
    expect(getJobs("decode").every(({ blob }) => blob === copy)).toBe(true);

    // the original only when it is larger on screen
    API.setAppState({ zoom: { value: 5 as any } });
    await waitFor(() =>
      expect(
        getJobs("decode").some(({ blob }) => blob === h.app.files.photo.blob),
      ).toBe(true),
    );
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("takes the photo when the host has no copy", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const read = vi.fn(async () => {
      throw new Error("no copy");
    });
    const mediumImages = { maxSide: 1600, read };
    await render(<Excalidraw renderer="webgl" mediumImages={mediumImages} />);
    addPhoto("photo");
    await waitFor(() =>
      expect(
        (getBackend() as any).images.get("photo" as FileId)?.current,
      ).toBeTruthy(),
    );
    expect(read).toHaveBeenCalledTimes(1);
    act(() => {});
  });
});
