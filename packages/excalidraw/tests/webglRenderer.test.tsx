import React from "react";
import { act, waitFor } from "@testing-library/react";
import { vi } from "vitest";

import { MIME_TYPES } from "@excalidraw/common";

import type { FileId } from "@excalidraw/element/types";

import { Excalidraw } from "../index";
import { promptEditors } from "../reactUtils";
import { FrameBudget } from "../renderer/webgl/frameBudget";
import { ViewMotion } from "../renderer/webgl/viewMotion";

import { API } from "./helpers/api";
import {
  GlobalTestState,
  mockBoundingClientRect,
  render,
  restoreOriginalGetBoundingClientRect,
  unmountComponent,
} from "./test-utils";

import type { WebGLBackend } from "../renderer/webgl/webglBackend";

const { h } = window;

const SIGNALED = 0x9119;

/** Takes every call, and says that all went well. */
const createGL = (canvas: HTMLCanvasElement) => {
  const calls: string[] = [];
  const target: Record<string, unknown> = {
    canvas,
    SIGNALED,
    getSyncParameter: () => SIGNALED,
    getExtension: () => null,
    getProgramInfoLog: () => "",
    getShaderInfoLog: () => "",
  };
  const gl = new Proxy(target, {
    get(_, name: string) {
      if (name in target) {
        return target[name];
      }
      if (/^[A-Z0-9_]+$/.test(name)) {
        // a constant
        return name.length;
      }
      return (...args: unknown[]) => {
        calls.push(name);
        return /^(create|fence)/.test(name) ? { name, args } : true;
      };
    },
  });
  return { gl, calls };
};

type Job = { type: string; [key: string]: any };

/** Answers each job as the worker does, with empty pictures. */
class FakeWorker {
  static jobs: Job[] = [];
  static isBroken = false;
  /** files that cannot be read */
  static gone = new Set<Blob>();
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  private isEnded = false;

  constructor() {
    if (FakeWorker.isBroken) {
      setTimeout(() => this.onerror?.());
    }
  }

  postMessage(job: Job) {
    FakeWorker.jobs.push(job);
    const picture = (id: string, size: number, natural: number) => ({
      id,
      natural: { width: natural, height: natural },
      width: size,
      height: size,
      pixels: new ArrayBuffer(size * size * 4),
    });
    const answer = FakeWorker.gone.has(job.blob)
      ? { type: "failed", id: job.id }
      : job.type === "probe"
      ? {
          type: "probed",
          infos: job.files.map(({ id }: { id: string }) => [
            id,
            { type: MIME_TYPES.jpg, width: 4000, height: 4000 },
          ]),
        }
      : job.type === "thumbnails"
      ? {
          type: "thumbnails",
          images: job.files.map(({ id, size }: { id: string; size: number }) =>
            picture(id, Math.min(250, Math.ceil(size)), 250),
          ),
        }
      : job.type === "prepare"
      ? { type: "prepared", id: job.id, blob: null }
      : { type: "decoded", ...picture(job.id, Math.ceil(job.size), 4000) };
    setTimeout(() => {
      if (!this.isEnded) {
        this.onmessage?.({ data: answer });
      }
    });
  }

  terminate() {
    this.isEnded = true;
  }
}

const getBackend = () => h.app.canvasLayers.backend as WebGLBackend | null;

const settle = () =>
  waitFor(() => {
    const stats = getBackend()!.getStats();
    expect(stats.pending).toBe(0);
    expect(stats.missing).toBe(0);
  });

const addPhoto = (id: string, x = 0) => {
  API.setElements([
    ...h.elements,
    API.createElement({
      type: "image",
      id,
      fileId: id as FileId,
      status: "saved",
      x,
      y: 0,
      width: 400,
      height: 400,
    }),
  ]);
  act(() =>
    h.app.addFiles([
      {
        id: id as FileId,
        fileName: `${id}.jpg`,
        mimeType: MIME_TYPES.jpg,
        blob: new Blob([id], { type: MIME_TYPES.jpg }),
        created: 1,
      },
    ]),
  );
};

describe("MyOC: the experimental WebGL renderer", () => {
  let contexts: ReturnType<typeof createGL>[] = [];
  let hasWebGL2 = true;
  const { prototype } = HTMLCanvasElement;
  const { getContext } = prototype;

  beforeEach(() => {
    contexts = [];
    hasWebGL2 = true;
    FakeWorker.jobs = [];
    FakeWorker.isBroken = false;
    FakeWorker.gone.clear();
    mockBoundingClientRect({ width: 1000, height: 800 });
    Object.assign(document.fonts, {
      addEventListener: () => {},
      removeEventListener: () => {},
    });
    vi.stubGlobal("Worker", FakeWorker);
    vi.stubGlobal("OffscreenCanvas", class {});
    URL.createObjectURL ??= () => "blob:test";
    URL.revokeObjectURL ??= () => {};
    // not a spy: the canvas mock is one, and the two would call each other
    prototype.getContext = function (
      this: HTMLCanvasElement,
      type: string,
      ...rest: any[]
    ) {
      if (type !== "webgl2") {
        return (getContext as Function).call(this, type, ...rest);
      }
      if (!hasWebGL2) {
        return null;
      }
      const context = createGL(this);
      contexts.push(context);
      return context.gl;
    } as any;
  });

  afterEach(() => {
    unmountComponent();
    prototype.getContext = getContext;
    restoreOriginalGetBoundingClientRect();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("is off when the host does not ask for it", async () => {
    await render(<Excalidraw />);
    expect(getBackend()).toBe(null);
    expect(contexts).toHaveLength(0);
    expect(FakeWorker.jobs).toHaveLength(0);
    expect(promptEditors.size).toBe(0);
    // and keeps nothing for it
    addPhoto("photo");
    void h.app.addImagePlaceholder(
      "thumbnail" as FileId,
      new File(["thumbnail"], "a.png", { type: MIME_TYPES.png }),
    );
    await waitFor(() =>
      expect(h.app.imageCache.has("thumbnail" as FileId)).toBe(true),
    );
    expect(
      h.app.imageCache.get("thumbnail" as FileId)!.thumbnailBlob,
    ).toBeUndefined();
    expect(contexts).toHaveLength(0);
    expect(FakeWorker.jobs).toHaveLength(0);
  });

  it("draws the scene in a canvas of its own", async () => {
    await render(<Excalidraw renderer="webgl" />);
    const backend = getBackend()!;
    expect(backend).not.toBe(null);
    expect(backend.canvas.isConnected).toBe(true);
    // the canvas of the other renderer takes no memory
    expect(h.app.canvas.width).toBe(0);

    API.setElements([API.createElement({ type: "rectangle", width: 100 })]);
    await settle();
    expect(contexts[0].calls).toContain("drawArraysInstanced");
  });

  it("draws nothing while nothing changes", async () => {
    await render(<Excalidraw renderer="webgl" />);
    API.setElements([API.createElement({ type: "rectangle", width: 100 })]);
    await settle();
    const { draws } = getBackend()!.getStats();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(getBackend()!.getStats().draws).toBe(draws);
  });

  it("can change while the editor is open", async () => {
    const onRendererFallback = vi.fn();
    await render(<Excalidraw onRendererFallback={onRendererFallback} />);
    const { rerender } = GlobalTestState.renderResult;

    rerender(
      <Excalidraw renderer="webgl" onRendererFallback={onRendererFallback} />,
    );
    await waitFor(() => expect(getBackend()).not.toBe(null));
    const { canvas } = getBackend()!;
    expect(promptEditors.has(h.app)).toBe(true);

    rerender(
      <Excalidraw renderer="canvas" onRendererFallback={onRendererFallback} />,
    );
    await waitFor(() => expect(getBackend()).toBe(null));
    // the host wanted that
    expect(onRendererFallback).not.toHaveBeenCalled();
    expect(canvas.isConnected).toBe(false);
    expect(promptEditors.size).toBe(0);
    // it has its size again
    await waitFor(() => expect(h.app.canvas.width).toBeGreaterThan(0));

    rerender(<Excalidraw renderer="webgl" />);
    await waitFor(() => expect(getBackend()).not.toBe(null));
  });

  it("goes back to Canvas 2D without WebGL2", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    hasWebGL2 = false;
    const onRendererFallback = vi.fn();
    await render(
      <Excalidraw renderer="webgl" onRendererFallback={onRendererFallback} />,
    );
    expect(onRendererFallback).toHaveBeenCalledTimes(1);
    expect(getBackend()).toBe(null);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(h.app.canvas.width).toBeGreaterThan(0);
  });

  it("goes back to Canvas 2D without workers, e.g. for a CSP", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    FakeWorker.isBroken = true;
    const onRendererFallback = vi.fn();
    await render(
      <Excalidraw renderer="webgl" onRendererFallback={onRendererFallback} />,
    );
    await waitFor(() => expect(getBackend()).toBe(null));
    expect(onRendererFallback).toHaveBeenCalledTimes(1);
    expect(promptEditors.size).toBe(0);
    // and does not try again with each render
    const count = contexts.length;
    API.setElements([API.createElement({ type: "rectangle" })]);
    expect(getBackend()).toBe(null);
    expect(contexts).toHaveLength(count);
  });

  it("goes back to Canvas 2D where a worker has no canvas", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal("OffscreenCanvas", undefined);
    delete (window as any).OffscreenCanvas;
    await render(<Excalidraw renderer="webgl" />);
    expect(getBackend()).toBe(null);
  });

  it("is a choice of each editor on a page", async () => {
    await render(
      <>
        <Excalidraw renderer="webgl" />
        <Excalidraw renderer="webgl" />
      </>,
    );
    await waitFor(() => expect(promptEditors.size).toBe(2));
    GlobalTestState.renderResult.rerender(
      <>
        <Excalidraw renderer="webgl" />
        <Excalidraw renderer="canvas" />
      </>,
    );
    await waitFor(() => expect(promptEditors.size).toBe(1));
  });

  it("waits for a lost context, but not in the background", async () => {
    const onRendererFallback = vi.fn();
    await render(
      <Excalidraw renderer="webgl" onRendererFallback={onRendererFallback} />,
    );
    const { canvas } = getBackend()!;
    let isHidden = true;
    vi.spyOn(document, "hidden", "get").mockImplementation(() => isHidden);
    const show = (isVisible: boolean) => {
      isHidden = !isVisible;
      document.dispatchEvent(new Event("visibilitychange"));
    };
    vi.useFakeTimers();
    try {
      (getBackend() as any).placeholderIcon = { isAlive: true };
      canvas.dispatchEvent(new Event("webglcontextlost"));
      vi.advanceTimersByTime(60_000);
      // its texture is gone too
      expect((getBackend() as any).placeholderIcon).toBe(null);
      expect(onRendererFallback).not.toHaveBeenCalled();

      // it comes back a moment after the page shows
      show(true);
      vi.advanceTimersByTime(1000);
      canvas.dispatchEvent(new Event("webglcontextrestored"));
      act(() => void vi.advanceTimersByTime(60_000));
      expect(onRendererFallback).not.toHaveBeenCalled();
      expect(getBackend()).not.toBe(null);

      // lost again, and this time for good
      canvas.dispatchEvent(new Event("webglcontextlost"));
      vi.advanceTimersByTime(3000);
      show(false);
      vi.advanceTimersByTime(60_000);
      expect(onRendererFallback).not.toHaveBeenCalled();
      show(true);
      act(() => void vi.advanceTimersByTime(5000));
      expect(onRendererFallback).toHaveBeenCalledTimes(1);
      expect(getBackend()).toBe(null);
    } finally {
      vi.useRealTimers();
    }
  });

  it("gives everything back on unmount", async () => {
    await render(<Excalidraw renderer="webgl" />);
    const { canvas } = getBackend()!;
    unmountComponent();
    expect(canvas.width).toBe(0);
    expect(promptEditors.size).toBe(0);
  });

  it("gets images sharp, and again after a zoom", async () => {
    await render(<Excalidraw renderer="webgl" />);
    addPhoto("photo");
    await waitFor(() =>
      expect(FakeWorker.jobs.some(({ type }) => type === "decode")).toBe(true),
    );
    await settle();
    const getLargest = () =>
      Math.max(
        ...FakeWorker.jobs
          .filter(({ type }) => type === "decode")
          .map(({ size }) => size),
      );
    const before = getLargest();
    expect(before).toBeGreaterThanOrEqual(400);

    API.setAppState({ zoom: { value: 2 as any } });
    await waitFor(() => expect(getLargest()).toBeGreaterThanOrEqual(800));
    await settle();
  });

  const getRecord = (id: string) =>
    (getBackend() as any).images.get(id as FileId);

  it("asks the host for a file that cannot be read", async () => {
    const again = new Blob(["again"], { type: MIME_TYPES.jpg });
    const rereadFile = vi.fn(async () => again);
    await render(<Excalidraw renderer="webgl" rereadFile={rereadFile} />);
    addPhoto("photo");
    await settle();

    FakeWorker.gone.add(h.app.files.photo.blob!);
    API.setAppState({ zoom: { value: 2 as any } });
    await waitFor(() =>
      expect(FakeWorker.jobs.some(({ blob }) => blob === again)).toBe(true),
    );
    await settle();
    expect(rereadFile).toHaveBeenCalledTimes(1);
    expect(getRecord("photo").current.size).toBeGreaterThanOrEqual(800);
  });

  it("keeps the picture of an image whose file is gone", async () => {
    const rereadFile = vi.fn(async () => null);
    await render(<Excalidraw renderer="webgl" rereadFile={rereadFile} />);
    addPhoto("photo");
    await settle();
    const { size } = getRecord("photo").current;

    FakeWorker.gone.add(h.app.files.photo.blob!);
    API.setAppState({ zoom: { value: 2 as any } });
    await waitFor(() => expect(rereadFile).toHaveBeenCalledTimes(1));
    await settle();
    expect(getRecord("photo").hasFailed).toBe(false);
    expect(getRecord("photo").current.size).toBe(size);
    // and does not ask for it again and again
    const { length } = FakeWorker.jobs;
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(FakeWorker.jobs).toHaveLength(length);
  });

  it("forgets the images that are gone from the board", async () => {
    await render(<Excalidraw renderer="webgl" />);
    addPhoto("a");
    addPhoto("b", 500);
    await settle();
    const { images } = getBackend() as any;
    const bytes = images.getBytes();
    API.setElements(h.elements.filter(({ id }) => id !== "a"));
    await waitFor(() => expect(getRecord("a")).toBe(undefined));
    expect(images.getBytes()).toBeLessThan(bytes);
    API.setElements([]);
    await waitFor(() => expect(images.getBytes()).toBe(0));
  });

  it("shows the still image of a large GIF that does not play", async () => {
    await render(<Excalidraw renderer="webgl" />);
    const image = new Image();
    Object.defineProperties(image, {
      naturalWidth: { value: 800 },
      naturalHeight: { value: 600 },
    });
    addPhoto("gif");
    await settle();
    act(() => {
      h.app.files = {
        gif: {
          ...h.app.files.gif,
          mimeType: MIME_TYPES.gif,
          blob: new Blob(["gif"], { type: MIME_TYPES.gif }),
        },
      } as any;
      h.app.imageCache.set("gif" as FileId, {
        image,
        mimeType: MIME_TYPES.gif,
        gifDecodeStatus: "deferred",
      });
    });
    API.setElements([]);
    await waitFor(() => expect(getRecord("gif")).toBe(undefined));
    API.setElements([
      API.createElement({
        type: "image",
        id: "gif",
        fileId: "gif" as FileId,
        status: "saved",
        width: 800,
        height: 600,
      }),
    ]);
    await waitFor(() => expect(getRecord("gif").current?.size).toBe(800));
  });

  it("ends the glide of the wheel when something else zooms", async () => {
    await render(<Excalidraw renderer="webgl" />);
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    act(() => h.app.wheel.zoomBy(-100));
    expect(h.state.zoom.value).toBeGreaterThan(1);
    API.setAppState({ zoom: { value: 0.5 as any } });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(h.state.zoom.value).toBe(0.5);

    // and else it gets to its end
    act(() => h.app.wheel.zoomBy(-100));
    await waitFor(() => expect(h.state.zoom.value).toBeCloseTo(0.6));
  });

  it("leaves nothing of the other renderer behind", async () => {
    await render(<Excalidraw />);
    API.setElements([API.createElement({ type: "rectangle", width: 100 })]);
    const layers = h.app.canvasLayers as any;
    await waitFor(() => expect(layers.drawn).not.toBe(null));
    const release = vi.spyOn(h.app.lateImages, "release");
    GlobalTestState.renderResult.rerender(<Excalidraw renderer="webgl" />);
    await waitFor(() => expect(getBackend()).not.toBe(null));
    expect(layers.drawn).toBe(null);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("loads no original in an `<img>`", async () => {
    await render(<Excalidraw renderer="webgl" />);
    addPhoto("photo");
    await settle();
    const { loading, originals } = h.app.lateImages as any;
    expect(loading.size).toBe(0);
    expect(originals.size).toBe(0);
  });
});

describe("MyOC: parts of the WebGL renderer", () => {
  it("lets no frame upload more than its share", () => {
    const budget = new FrameBudget();
    budget.begin(1000, 2);
    expect(budget.getMegabytes()).toBe(2);
    budget.addUpload(1.5, 1);
    expect(budget.getMegabytes()).toBe(0.5);
    budget.use(1);
    expect(budget.getMegabytes()).toBe(0);
    budget.begin(1000, 2);
    expect(budget.getMegabytes()).toBe(2);
  });

  it("does the first step of a frame also when it takes long", () => {
    const budget = new FrameBudget();
    budget.begin(1, 1);
    expect(budget.has(50)).toBe(true);
    expect(budget.has(50)).toBe(false);
  });

  it("looks ahead where a pan goes, and not after it stops", () => {
    const motion = new ViewMotion();
    for (let i = 0; i < 6; i++) {
      motion.update([i * 50, 0, i * 50 + 1000, 700], 1, i * 16);
    }
    const ahead = motion.getAhead()!;
    expect(ahead.bounds[2]).toBeGreaterThan(1250);
    expect(ahead.bounds[1]).toBe(0);
    motion.stop();
    expect(motion.getAhead()).toBe(null);
  });
});
