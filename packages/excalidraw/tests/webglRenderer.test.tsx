import React from "react";
import { act, waitFor } from "@testing-library/react";
import { vi } from "vitest";

import { MIME_TYPES } from "@excalidraw/common";
import { decodeThumbHash } from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import { Excalidraw } from "../index";
import { promptEditors } from "../reactUtils";
import { FrameBudget } from "../renderer/webgl/frameBudget";
import { HashTextures } from "../renderer/webgl/hashTextures";
import { LossGuard } from "../renderer/webgl/lossGuard";
import { FLOATS_PER_QUAD, QUAD } from "../renderer/webgl/program";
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
  /** what may never happen, see `afterEach` */
  const faults: string[] = [];
  const deleted = new Set<unknown>();
  const bound = new Map<number, unknown>();
  let unit = "TEXTURE0".length;
  const watch = (name: string, args: unknown[]) => {
    if (name === "deleteTexture") {
      deleted.add(args[0]);
    } else if (name === "activeTexture") {
      unit = args[0] as number;
    } else if (name === "bindTexture") {
      if (deleted.has(args[1])) {
        faults.push("a deleted texture is used");
      }
      bound.set(unit, args[1]);
    } else if (
      name === "clear" &&
      [...bound.values()].some((texture) => texture)
    ) {
      faults.push("a draw starts with the texture of an upload");
    }
  };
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
        watch(name, args);
        return /^(create|fence)/.test(name) ? { name, args } : true;
      };
    },
  });
  return { gl, calls, faults };
};

type Job = { type: string; [key: string]: any };

/** Answers each job as the worker does, with empty pictures. */
class FakeWorker {
  static jobs: Job[] = [];
  static isBroken = false;
  /** files that cannot be read */
  static gone = new Set<Blob>();
  /** files that a worker never ends with */
  static stuck = new Set<Blob>();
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
    if (FakeWorker.stuck.has(job.blob)) {
      return;
    }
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

/** what the last list draws */
const getQuads = () => {
  const { quads, list } = getBackend() as any;
  const count = (list?.batches ?? []).reduce(
    (sum: number, batch: { count: number }) => sum + batch.count,
    0,
  );
  return Array.from({ length: count }, (_, index) => {
    const at = (offset: number) => quads[index * FLOATS_PER_QUAD + offset];
    return {
      width: at(2) * 2,
      height: at(3) * 2,
      angle: Math.atan2(at(5), at(4)),
      kind: at(17),
    };
  });
};
const getTextures = () =>
  (getBackend() as any).list.batches.flatMap(
    ({ textures }: { textures: unknown[] }) => textures,
  );

const settle = () =>
  waitFor(() => {
    const stats = getBackend()!.getStats();
    expect(stats.pending).toBe(0);
    expect(stats.missing).toBe(0);
  });

const addPhoto = (
  id: string,
  x = 0,
  blob = new Blob([id], { type: MIME_TYPES.jpg }),
) => {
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
        blob,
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
    FakeWorker.stuck.clear();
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
    expect(contexts.flatMap(({ faults }) => faults)).toEqual([]);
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

  /** its texture got smaller while it was out of the view */
  const shrink = (id: string, size: number) => {
    const { images } = getBackend() as any;
    images.shrink(getRecord(id), size);
  };
  const setImage = (id: string, width: number, height: number) => {
    const image = new Image();
    Object.defineProperties(image, {
      naturalWidth: { value: width },
      naturalHeight: { value: height },
    });
    h.app.imageCache.set(id as FileId, {
      image,
      mimeType: MIME_TYPES.jpg,
    });
  };
  const countDecodes = () =>
    FakeWorker.jobs.filter(({ type }) => type === "decode").length;

  it("does not decode a file that is gone again and again", async () => {
    await render(<Excalidraw renderer="webgl" />);
    addPhoto("photo");
    await settle();
    setImage("photo", 250, 250);
    shrink("photo", 100);
    expect(getRecord("photo").current.size).toBeLessThan(250);

    FakeWorker.gone.add(h.app.files.photo.blob!);
    API.setAppState({ zoom: { value: 2 as any } });
    await waitFor(() => expect(getRecord("photo").isDead).toBe(true));
    // the `<img>` that is there has more
    await waitFor(() => expect(getRecord("photo").current.size).toBe(250));
    await settle();
    const count = countDecodes();
    for (let i = 0; i < 10; i++) {
      API.setAppState({ scrollX: i * 5 });
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    expect(countDecodes()).toBe(count);
  });

  it("tries a file again when the page shows", async () => {
    let blob: Blob | null = null;
    const rereadFile = vi.fn(async () => blob);
    await render(<Excalidraw renderer="webgl" rereadFile={rereadFile} />);
    addPhoto("photo");
    await settle();
    FakeWorker.gone.add(h.app.files.photo.blob!);
    API.setAppState({ zoom: { value: 2 as any } });
    await waitFor(() => expect(getRecord("photo").isDead).toBe(true));

    blob = new Blob(["again"], { type: MIME_TYPES.jpg });
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() =>
      expect(getRecord("photo").current.size).toBeGreaterThanOrEqual(800),
    );
    // this one gets lost too
    FakeWorker.gone.add(blob);
    blob = new Blob(["and again"], { type: MIME_TYPES.jpg });
    await settle();
    shrink("photo", 300);
    API.setAppState({ zoom: { value: 4 as any } });
    await waitFor(() =>
      expect(getRecord("photo").current.size).toBeGreaterThanOrEqual(1500),
    );
    expect(rereadFile).toHaveBeenCalledTimes(3);
  });

  it("shows an image with no picture at all when its file is back", async () => {
    await render(<Excalidraw renderer="webgl" />);
    const gone = new Blob(["gone"], { type: MIME_TYPES.jpg });
    FakeWorker.gone.add(gone);
    addPhoto("photo", 0, gone);
    await waitFor(() => expect(getRecord("photo")?.hasFailed).toBe(true));
    FakeWorker.gone.clear();
    document.dispatchEvent(new Event("visibilitychange"));
    await waitFor(() => expect(getRecord("photo").current).not.toBe(null));
    expect(getRecord("photo").hasFailed).toBe(false);
    await settle();
  });

  it("takes a new file in place of one that is gone", async () => {
    await render(<Excalidraw renderer="webgl" />);
    addPhoto("photo");
    await settle();
    FakeWorker.gone.add(h.app.files.photo.blob!);
    API.setAppState({ zoom: { value: 2 as any } });
    await waitFor(() => expect(getRecord("photo").isDead).toBe(true));
    h.app.files = {
      photo: {
        ...h.app.files.photo,
        blob: new Blob(["new"], { type: MIME_TYPES.jpg }),
      },
    } as any;
    API.setElements([...h.elements]);
    API.updateElement(h.elements[0], { x: 10 });
    await waitFor(() =>
      expect(getRecord("photo").current.size).toBeGreaterThanOrEqual(800),
    );
  });

  it("goes back to the file when its smaller copy cannot be decoded", async () => {
    await render(<Excalidraw renderer="webgl" />);
    addPhoto("photo");
    await settle();
    const middle = new Blob(["middle"], { type: MIME_TYPES.jpg });
    const { images } = getBackend() as any;
    images.onMiddle("photo", middle);
    expect(getRecord("photo").middle).toBe(middle);
    FakeWorker.gone.add(middle);
    API.setAppState({ zoom: { value: 2 as any } });
    await waitFor(() =>
      expect(getRecord("photo").current.size).toBeGreaterThanOrEqual(800),
    );
    expect(getRecord("photo").middle).toBe(null);
    expect(images.getMiddleBytes()).toBe(0);
  });

  it("asks the host for a few files at one time", async () => {
    let running = 0;
    let most = 0;
    const rereadFile = vi.fn(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve, 10));
      running--;
      return null;
    });
    await render(<Excalidraw renderer="webgl" rereadFile={rereadFile} />);
    for (let i = 0; i < 10; i++) {
      const gone = new Blob([`${i}`], { type: MIME_TYPES.jpg });
      FakeWorker.gone.add(gone);
      addPhoto(`photo${i}`, i, gone);
    }
    await waitFor(() => expect(rereadFile).toHaveBeenCalledTimes(10));
    expect(most).toBeLessThanOrEqual(6);
  });

  it("takes an image that is removed and comes back during its decode", async () => {
    await render(<Excalidraw renderer="webgl" />);
    addPhoto("photo");
    const { elements } = h;
    await waitFor(() => expect(countDecodes()).toBeGreaterThan(0));
    API.setElements([]);
    await waitFor(() => expect(getRecord("photo")).toBe(undefined));
    API.setElements(elements);
    await waitFor(() => expect(getRecord("photo")?.current).toBeTruthy());
    await settle();
    expect((getBackend() as any).images.getWaitingBytes()).toBe(0);
  });

  it("gets an SVG sharp up to its largest size, and then rests", async () => {
    await render(<Excalidraw renderer="webgl" />);
    addPhoto("svg");
    await settle();
    setImage("svg", 100, 100);
    h.app.imageCache.get("svg" as FileId)!.mimeType = MIME_TYPES.svg;
    h.app.files = {
      svg: {
        ...h.app.files.svg,
        mimeType: MIME_TYPES.svg,
        blob: new Blob(["svg"], { type: MIME_TYPES.svg }),
      },
    } as any;
    for (const zoom of [6, 10]) {
      API.setAppState({ zoom: { value: zoom as any } });
      API.updateElement(h.elements[0], { x: zoom });
      await waitFor(() => expect(getRecord("svg").current.size).toBe(2048));
      await settle();
    }
  });

  it("draws the label of a shape again after it was edited", async () => {
    await render(<Excalidraw renderer="webgl" />);
    const container = API.createElement({
      type: "rectangle",
      id: "box",
      width: 200,
      height: 100,
      boundElements: [{ id: "label", type: "text" }],
    });
    const text = API.createElement({
      type: "text",
      id: "label",
      text: "label",
      containerId: "box",
    });
    API.setElements([container, text]);
    await settle();
    const getNode = () => (getBackend() as any).nodeOf.get("box");
    const { key } = getNode().entry;
    // no draw of its own, or it would show twice
    API.setAppState({ editingTextElement: text as any });
    await waitFor(() => expect(getNode().isTextShown).toBe(false));
    await settle();
    expect(getNode().entry.key).not.toBe(key);
    const { rasters } = (getBackend() as any).cells;
    API.setAppState({ editingTextElement: null });
    await waitFor(() => expect(getNode().isTextShown).toBe(true));
    await settle();
    expect((getBackend() as any).cells.rasters).toBeGreaterThan(rasters);
  });

  describe("draws again for a change that is not in an element", () => {
    const backend = () => getBackend() as any;
    const draw = (change: (scene: any) => void) => {
      const scene = {
        ...backend().scene,
        layers: { ...backend().scene.layers },
        renderConfig: { ...backend().scene.renderConfig },
      };
      change(scene);
      backend().render(scene);
    };

    it("at once for new content, also after another draw in the frame", async () => {
      await render(<Excalidraw renderer="webgl" />);
      addPhoto("photo");
      await settle();
      const timeline = { currentTime: 5 };
      Object.defineProperty(document, "timeline", {
        value: timeline,
        configurable: true,
      });
      try {
        // its own callback has drawn in this frame
        backend().lastDrawFrame = timeline.currentTime;
        const { draws } = getBackend()!.getStats();
        draw(({ layers }) => layers.frame++);
        expect(getBackend()!.getStats().draws).toBe(draws + 1);
      } finally {
        delete (document as any).timeline;
      }
    });

    it("for the dots", async () => {
      await render(<Excalidraw renderer="webgl" />);
      await settle();
      const { draws } = getBackend()!.getStats();
      draw(({ renderConfig }) => (renderConfig.dotGridStrength = 0.3));
      expect(getBackend()!.getStats().draws).toBe(draws + 1);
      draw(() => {});
      expect(getBackend()!.getStats().draws).toBe(draws + 1);
    });

    it("for the color behind the link icons", async () => {
      await render(<Excalidraw renderer="webgl" />);
      API.setElements([API.createElement({ type: "rectangle", width: 100 })]);
      await settle();
      const { list } = backend();
      API.setAppState({ viewBackgroundColor: "#ff0000" });
      await waitFor(() => expect(backend().list).not.toBe(list));
    });

    it("for the button of a hidden image, when the view turns", async () => {
      await render(<Excalidraw renderer="webgl" />);
      addPhoto("photo");
      act(() => h.app.api.markFileSpoilered("photo" as FileId, true));
      await waitFor(() => expect(getQuads()).toHaveLength(2));
      await settle();
      // it stays level, in each step
      for (const rotation of [0.1, 0.2, 0.5]) {
        draw((scene) => {
          scene.appState = { ...scene.appState, viewpointRotation: rotation };
        });
        backend().update();
        expect(getQuads()[1].angle).toBeCloseTo(-rotation);
      }
    });

    it("for the button when it takes no click any more", async () => {
      await render(<Excalidraw renderer="webgl" />);
      addPhoto("photo");
      act(() => h.app.api.markFileSpoilered("photo" as FileId, true));
      await waitFor(() => expect(getQuads()).toHaveLength(2));
      await settle();
      draw(({ renderConfig }) => {
        renderConfig.spoiler = { ...renderConfig.spoiler, overlay: null };
      });
      expect(getQuads()).toHaveLength(1);
    });
  });

  describe("GIFs", () => {
    const addGif = (id: string, x = 0, size = 400) => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 800;
      h.app.imageCache.set(
        id as FileId,
        {
          image: new Image(),
          mimeType: MIME_TYPES.gif,
          gifDecodeStatus: "success",
          gif: { frames: [canvas], delays: [100], width: 800, height: 800 },
        } as any,
      );
      API.setElements([
        ...h.elements,
        API.createElement({
          type: "image",
          id,
          fileId: id as FileId,
          status: "saved",
          x,
          width: size,
          height: size,
        }),
      ]);
    };
    const getGif = (id: string) => (getBackend() as any).gifs.get(id);

    it("have no more px than the screen shows, and only in the view", async () => {
      await render(<Excalidraw renderer="webgl" />);
      addGif("large", 0, 800);
      await waitFor(() => expect(getGif("large")?.width).toBe(800));
      addGif("small", 100, 200);
      await waitFor(() => expect(getGif("small")?.width).toBe(200));
      // just outside of the view
      addGif("near", 1050, 100);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(getGif("near")).toBe(undefined);

      API.setAppState({ zoom: { value: 0.5 as any } });
      await waitFor(() => expect(getGif("large").width).toBe(400));
      await waitFor(() => expect(getGif("near")).toBeTruthy());
    });

    it("share their limit", async () => {
      await render(<Excalidraw renderer="webgl" />);
      for (let i = 0; i < 60; i++) {
        addGif(`gif${i}`, i * 3, 790);
      }
      await waitFor(() => expect(getGif("gif59")?.width).toBe(400));
      expect((getBackend() as any).getGifBytes()).toBeLessThanOrEqual(
        128 * 1024 * 1024,
      );
    });
  });

  describe("ThumbHash", () => {
    const thumbHash = "1QcSHQRnh493V4dIh4eXh1h4kJUI";
    const backend = () => getBackend() as any;
    const addImage = (id: string, props = {}) =>
      API.setElements([
        ...h.elements,
        API.createElement({
          type: "image",
          id,
          fileId: id as FileId,
          status: "saved",
          width: 400,
          height: 400,
          ...props,
        }),
      ]);
    const withHash = (id: string) =>
      API.updateElement(h.elements.find((element) => element.id === id)!, {
        thumbHash,
      } as any);

    it("shows for an image with no picture, and no icon", async () => {
      await render(<Excalidraw renderer="webgl" />);
      addImage("photo");
      withHash("photo");
      await waitFor(() =>
        expect(getQuads()).toMatchObject([{ kind: QUAD.image }]),
      );
      expect(getTextures()).toEqual(backend().hashes.pages);
      await settle();
    });

    it("shows at once after a lost context", async () => {
      await render(<Excalidraw renderer="webgl" />);
      addPhoto("photo");
      withHash("photo");
      await settle();
      const { canvas } = backend();
      canvas.dispatchEvent(new Event("webglcontextlost"));
      canvas.dispatchEvent(new Event("webglcontextrestored"));
      backend().update();
      expect(getQuads()).toMatchObject([{ kind: QUAD.image }]);
      expect(getTextures()).toEqual(backend().hashes.pages);
      await waitFor(() =>
        expect(getTextures()).toEqual([getRecord("photo").current?.texture]),
      );
    });

    it("covers a hidden image in each frame of a zoom", async () => {
      await render(<Excalidraw renderer="webgl" />);
      addPhoto("photo");
      withHash("photo");
      await settle();
      act(() => h.app.api.markFileSpoilered("photo" as FileId, true));
      await waitFor(() => expect(getQuads()[1]?.kind).toBe(QUAD.cell));
      const { rasters } = backend().cells;
      for (let i = 1; i <= 10; i++) {
        const { scene } = backend();
        backend().render({
          ...scene,
          appState: {
            ...scene.appState,
            shouldCacheIgnoreZoom: i < 10,
            zoom: { value: 1 + i * 0.3 },
          },
        });
        backend().update();
        const [cover, button, ...others] = getQuads();
        expect(cover).toMatchObject({ kind: QUAD.image, width: 400 });
        expect(button).toMatchObject({ kind: QUAD.cell });
        // it keeps its size on screen
        expect(button.height * (1 + i * 0.3)).toBeCloseTo(72, 0);
        expect(others).toEqual([]);
        expect(getTextures()).not.toContain(
          getRecord("photo").current?.texture,
        );
      }
      // nothing had to be drawn for it
      expect(backend().cells.rasters).toBe(rasters);
    });

    it("covers a hidden image with a plain color without one", async () => {
      await render(<Excalidraw renderer="webgl" />);
      addPhoto("photo");
      await settle();
      act(() => h.app.api.markFileSpoilered("photo" as FileId, true));
      await waitFor(() =>
        expect(getQuads()).toMatchObject([
          { kind: QUAD.solid },
          { kind: QUAD.cell },
        ]),
      );
    });

    it("makes room for new ones, but keeps those that show", () => {
      const { gl } = createGL(document.createElement("canvas"));
      const hashes = new HashTextures(gl as any);
      const invalid = vi.spyOn(console, "warn").mockImplementation(() => {});
      hashes.startList(1);
      expect(hashes.get("%")).toBe(null);
      expect(invalid).toHaveBeenCalledTimes(1);
      const first = hashes.get(thumbHash);
      expect(first).not.toBe(null);
      expect(hashes.get(thumbHash)).toBe(first);
      expect(hashes.getBytes()).toBe(4 * 1024 * 1024);

      // all others that there is room for
      const getHash = (index: number) =>
        btoa(
          atob(thumbHash).slice(0, -2) +
            String.fromCharCode(index & 255, index >> 8),
        );
      let now = 1;
      for (let index = 0; index < 3600; index++) {
        while (hashes.get(getHash(index)) === undefined) {
          hashes.startList(++now);
        }
      }
      expect(hashes.getBytes()).toBe(4 * 4 * 1024 * 1024);
      // the oldest gave way, and one that shows does not
      hashes.startList(now + 2);
      const shown = hashes.get(getHash(3000));
      expect(hashes.get("AAAA////AAAA////AAAA////AAAA")).not.toBe(null);
      hashes.startList(now + 3);
      expect(hashes.get(getHash(3000))).toBe(shown);
    });

    it("stops when a list needs more than there is room for", () => {
      const { gl } = createGL(document.createElement("canvas"));
      const hashes = new HashTextures(gl as any);
      hashes.startList(1);
      vi.spyOn(hashes as any, "findPlace").mockReturnValue(null);
      const make = vi.spyOn(hashes as any, "make");
      expect(hashes.get(thumbHash)).toBe(null);
      expect(hashes.get("AAAA////AAAA////AAAA////AAAA")).toBe(null);
      expect(make).toHaveBeenCalledTimes(1);
      expect(hashes.hasSkipped).toBe(false);
    });

    it("does not take one with no size", () => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(decodeThumbHash(btoa("\0\0\0\0\0"))).toBe(null);
    });

    it("draws no more when there is no room for the button", async () => {
      await render(<Excalidraw renderer="webgl" />);
      addPhoto("photo");
      await settle();
      backend().atlas.reserve = () => null;
      act(() => h.app.api.markFileSpoilered("photo" as FileId, true));
      await waitFor(() =>
        expect(getQuads()).toMatchObject([{ kind: QUAD.solid }]),
      );
      // it tries to make room some times, and the view comes to a rest
      await new Promise((resolve) => setTimeout(resolve, 800));
      const { draws } = getBackend()!.getStats();
      await new Promise((resolve) => setTimeout(resolve, 200));
      expect(getBackend()!.getStats().draws).toBe(draws);
    });
  });

  it("moves and fades a label as the host wants it", async () => {
    await render(<Excalidraw renderer="webgl" />);
    API.setElements([
      API.createElement({
        type: "rectangle",
        id: "box",
        width: 200,
        height: 100,
        boundElements: [{ id: "label", type: "text" }],
      }),
      API.createElement({
        type: "text",
        id: "label",
        text: "label",
        containerId: "box",
      }),
    ]);
    await settle();
    const getNode = () => (getBackend() as any).nodeOf.get("box");
    const { entry } = getNode();
    const { rasters } = (getBackend() as any).cells;

    // the picture has the label in it: it moves as a whole
    act(() =>
      h.app.api.setElementRenderOverrides(
        new Map([["box", { offset: { x: 50, y: 0 } }]]),
      ),
    );
    await waitFor(() => expect(getNode().state.offset.x).toBe(50));
    await settle();
    expect(getNode().entry).toBe(entry);
    expect((getBackend() as any).cells.rasters).toBe(rasters);

    act(() =>
      h.app.api.setElementRenderOverrides(new Map([["label", { opacity: 0 }]])),
    );
    await waitFor(() => expect(getNode().entry).not.toBe(entry));
  });

  it("shows an embed as soon as it is valid", async () => {
    await render(<Excalidraw renderer="webgl" />);
    API.setElements([
      API.createElement({ type: "embeddable", id: "embed", width: 200 }),
    ]);
    await settle();
    const getNode = () => (getBackend() as any).nodeOf.get("embed");
    const { validation, entry } = getNode();
    (h.app as any).embedsValidationStatus.set("embed", !validation);
    act(() => h.app.imagePlaceholderUpdateEmitter.trigger());
    await waitFor(() => expect(getNode().validation).toBe(!validation));
    expect(getNode().entry).not.toBe(entry);
  });

  it("makes its list again when a texture of it is gone", async () => {
    await render(<Excalidraw renderer="webgl" />);
    addPhoto("photo");
    await settle();
    const { list } = getBackend() as any;
    // another image needs the room
    shrink("photo", 100);
    (getBackend() as any).needsDraw = true;
    (getBackend() as any).update();
    expect((getBackend() as any).list).not.toBe(list);
    expect(getTextures()).toEqual([getRecord("photo").current.texture]);
  });

  it("drops the decode of an image that is hidden meanwhile", async () => {
    await render(<Excalidraw renderer="webgl" />);
    addPhoto("photo");
    await waitFor(() => expect(countDecodes()).toBe(1));
    const upload = vi.spyOn((getBackend() as any).images, "allocate");
    act(() => h.app.api.markFileSpoilered("photo" as FileId, true));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(upload).not.toHaveBeenCalled();
    expect(getRecord("photo")).toMatchObject({
      current: null,
      isUploading: false,
    });
    expect((getBackend() as any).images.getWaitingBytes()).toBe(0);
    // and it comes when it shows again
    act(() => h.app.api.markFileSpoilered("photo" as FileId, false));
    await waitFor(() => expect(getRecord("photo").current).not.toBe(null));
    await settle();
  });

  it("keeps no frame with an image that is hidden while the context is lost", async () => {
    await render(<Excalidraw renderer="webgl" />);
    addPhoto("photo");
    await settle();
    const { canvas } = getBackend()!;
    canvas.dispatchEvent(new Event("webglcontextlost"));
    API.setAppState({ scrollX: 10 });
    expect(canvas.style.visibility).toBe("");
    act(() => h.app.api.markFileSpoilered("photo" as FileId, true));
    await waitFor(() => expect(canvas.style.visibility).toBe("hidden"));
    canvas.dispatchEvent(new Event("webglcontextrestored"));
    await waitFor(() => expect(canvas.style.visibility).toBe(""));
    expect(getQuads()[0].kind).toBe(QUAD.solid);
  });

  it("covers an image as soon as it is a spoiler", async () => {
    await render(<Excalidraw renderer="webgl" handleKeyboardGlobally />);
    addPhoto("spoiler");
    addPhoto("other", 500);
    await settle();
    // the repaint comes with the next frame, as with Canvas 2D
    const expectKinds = (kinds: string[]) =>
      waitFor(() => {
        const { nodes } = getBackend() as unknown as {
          nodes: { element: { id: string }; kind: string }[];
        };
        expect(
          nodes.map(({ element, kind }) => `${element.id} ${kind}`),
        ).toEqual(kinds);
      });
    await expectKinds(["spoiler image", "other image"]);

    const id = "spoiler" as FileId;
    act(() => h.app.api.markFileSpoilered(id, true));
    await expectKinds(["spoiler cover", "other image"]);
    act(() => h.app.api.setSpoileredFileVisibility(id, "shown"));
    await expectKinds(["spoiler image", "other image"]);
    act(() => h.app.api.setSpoileredFileVisibility(id, "hidden"));
    await expectKinds(["spoiler cover", "other image"]);
    act(() => h.app.api.markFileSpoilered(id, false));
    await expectKinds(["spoiler image", "other image"]);
  });

  it("frees what does not show when the page is hidden", async () => {
    await render(<Excalidraw renderer="webgl" />);
    addPhoto("a");
    addPhoto("b", 5000);
    await settle();
    const { images } = getBackend() as any;
    images.workers.idle.push({ terminate: vi.fn() });
    const bytes = images.getBytes();
    getBackend()!.goToBackground();
    expect(images.workers.idle).toHaveLength(0);
    expect(images.getBytes()).toBeLessThanOrEqual(bytes);
    expect(getRecord("a").current.size).toBeGreaterThanOrEqual(400);
  });

  it("replaces a worker that never answers", async () => {
    await render(<Excalidraw renderer="webgl" />);
    const { workers } = (getBackend() as any).images;
    const blob = new Blob(["stuck"]);
    FakeWorker.stuck.add(blob);
    const failed = vi.spyOn(workers.on, "failed");
    vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    vi.useFakeTimers();
    try {
      workers.start(
        { id: "x", blob, info: null, size: 100, wantsMiddle: "no" },
        1,
      );
      expect(workers.isBusy("x")).toBe(true);
      vi.advanceTimersByTime(29_000);
      expect(failed).not.toHaveBeenCalled();
      vi.advanceTimersByTime(2000);
      expect(failed).toHaveBeenCalledWith("x");
      expect(workers.isBusy("x")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("goes back to Canvas 2D when a restored context does not work", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const onRendererFallback = vi.fn();
    await render(
      <Excalidraw renderer="webgl" onRendererFallback={onRendererFallback} />,
    );
    const backend = getBackend() as any;
    backend.canvas.dispatchEvent(new Event("webglcontextlost"));
    backend.start = () => {
      throw new Error("no program");
    };
    act(() => {
      backend.canvas.dispatchEvent(new Event("webglcontextrestored"));
    });
    expect(onRendererFallback).toHaveBeenCalledTimes(1);
    expect(getBackend()).toBe(null);
  });

  it("draws at once when it is switched off during a zoom", async () => {
    await render(<Excalidraw renderer="webgl" />);
    API.setElements([API.createElement({ type: "rectangle", width: 100 })]);
    await settle();
    API.setAppState({
      shouldCacheIgnoreZoom: true,
      zoom: { value: 1.1 as any },
    });
    const layers = h.app.canvasLayers as any;
    const widths: number[] = [];
    const { update } = layers;
    layers.update = (...args: unknown[]) => {
      widths.push(h.app.canvas.width);
      return update.apply(layers, args);
    };
    GlobalTestState.renderResult.rerender(<Excalidraw renderer="canvas" />);
    await waitFor(() => expect(widths.length).toBeGreaterThan(0));
    expect(Math.min(...widths)).toBeGreaterThan(0);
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
  it("takes less after a loss of the context, and gives up at the second", () => {
    const guard = new LossGuard(true);
    expect(guard.onLost(10_000, false)).toBe(false);
    expect(guard.share).toBe(0.5);
    guard.onRestored(10_100);
    expect(guard.getCalm(10_100)).toBeGreaterThan(1000);
    expect(guard.getCalm(20_000)).toBe(0);
    // as in the record of an iPad
    expect(guard.onLost(37_000, false)).toBe(true);
    // turned on again: one more try, with less
    expect(guard.share).toBe(0.25);
    expect(guard.onLost(60_000, false)).toBe(false);
    expect(guard.share).toBe(0.25);
    // long after it
    expect(guard.onLost(600_000, false)).toBe(false);
  });

  it("does not count a loss in the background, or on a computer", () => {
    const guard = new LossGuard(true);
    expect(guard.onLost(10_000, true)).toBe(false);
    guard.onShown(11_000);
    expect(guard.onLost(11_500, false)).toBe(false);
    guard.onRestored(11_600);
    expect(guard.share).toBe(1);
    expect(guard.getCalm(11_600)).toBe(0);

    const computer = new LossGuard(false);
    expect(computer.onLost(10_000, false)).toBe(false);
    expect(computer.onLost(11_000, false)).toBe(false);
    expect(computer.share).toBe(1);
  });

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
