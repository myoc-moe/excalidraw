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

  it("does not ask a photo for more px than it has", async () => {
    const copy = new Blob(["copy"], { type: MIME_TYPES.jpg });
    const mediumImages = { maxSide: 1600, read: async () => copy };
    // the size is not in its header, as for AVIF
    FakeWorker.info = null;
    FakeWorker.natural = 2400;
    await render(<Excalidraw renderer="webgl" mediumImages={mediumImages} />);
    addPhoto("photo");
    await settle();
    API.setAppState({ zoom: { value: 7.5 as any } });
    const getRecord = () => (getBackend() as any).images.get("photo");
    await waitFor(() => expect(getRecord().current.size).toBe(2400));
    await settle();
    const { length } = getJobs("decode");
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(getJobs("decode")).toHaveLength(length);
  });

  it("asks the host for a medium copy again, and takes a late one", async () => {
    const copy = new Blob(["copy"], { type: MIME_TYPES.jpg });
    let answer: Blob | null = null;
    const read = vi.fn(async () => answer);
    const mediumImages = { maxSide: 1600, read };
    await render(<Excalidraw renderer="webgl" mediumImages={mediumImages} />);
    addPhoto("photo");
    const getRecord = () => (getBackend() as any).images.get("photo");
    await waitFor(() => expect(getRecord()?.hostCopy).toBe("none"));
    // the first visit: the host makes it then
    answer = copy;
    Object.assign(getRecord(), { askAgainAt: 0, middle: null });
    API.setAppState({ zoom: { value: 2 as any } });
    await waitFor(() => expect(getRecord().middle).toBe(copy));
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("keeps the copies of the host within a limit", async () => {
    const mediumImages = {
      maxSide: 1600,
      read: async () => {
        const copy = new Blob(["copy"], { type: MIME_TYPES.jpg });
        Object.defineProperty(copy, "size", { value: 20 * MB });
        return copy;
      },
    };
    await render(<Excalidraw renderer="webgl" mediumImages={mediumImages} />);
    const { images } = getBackend() as any;
    for (let i = 0; i < 6; i++) {
      addPhoto(`photo${i}`, i * 3000);
      API.setAppState({ scrollX: -i * 3000 });
      await waitFor(() => expect(images.get(`photo${i}`)?.middle).toBeTruthy());
    }
    expect(images.getMiddleBytes()).toBe(60 * MB);
    expect(images.get("photo0")).toMatchObject({
      middle: null,
      hostCopy: "unknown",
    });
  });

  it("asks once for a copy around the view, also over the limit", async () => {
    const read = vi.fn(async () => {
      const copy = new Blob(["copy"], { type: MIME_TYPES.jpg });
      Object.defineProperty(copy, "size", { value: MB });
      return copy;
    });
    const mediumImages = { maxSide: 1600, read };
    await render(<Excalidraw renderer="webgl" mediumImages={mediumImages} />);
    const { images } = getBackend() as any;
    images.middleBytes = 64 * MB;
    // just out of the view, which is 1000 px wide
    addPhoto("photo", 1100);
    const getRecord = () => images.get("photo");
    await waitFor(() => expect(getRecord()?.current).toBeTruthy());
    await settle();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(getRecord().isInView).toBe(false);
    expect(getRecord().middle).toBeTruthy();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("knows that a copy is one px smaller than asked for", async () => {
    const copy = new Blob(["copy"], { type: MIME_TYPES.jpg });
    const mediumImages = { maxSide: 1600, read: async () => copy };
    await render(<Excalidraw renderer="webgl" mediumImages={mediumImages} />);
    addPhoto("photo");
    const { images } = getBackend() as any;
    await waitFor(() => expect(images.get("photo")?.current).toBeTruthy());
    const record = images.get("photo");
    Object.assign(record, { isFromMiddle: true, askedSize: 1600 });
    const pixels = new ArrayBuffer(1599 * 8 * 4);
    const image = { id: "photo", natural: null, width: 1599, height: 8 };
    images.onDecoded({ ...image, pixels });
    expect(record.middleSize).toBe(1599);
  });

  it("keeps waiting for a copy when the file gets a new object", async () => {
    let answer: (copy: Blob) => void = () => {};
    const copy = new Blob(["copy"], { type: MIME_TYPES.jpg });
    const read = () => new Promise<Blob>((resolve) => (answer = resolve));
    const mediumImages = { maxSide: 1600, read };
    await render(<Excalidraw renderer="webgl" mediumImages={mediumImages} />);
    addPhoto("photo");
    const getRecord = () => (getBackend() as any).images.get("photo");
    await waitFor(() => expect(getRecord()?.hostCopy).toBe("asked"));
    // as at the end of an insert, which adds the ThumbHash
    h.app.files = { photo: { ...h.app.files.photo } } as any;
    answer(copy);
    await waitFor(() => expect(getRecord().middle).toBe(copy));
    await settle();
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
