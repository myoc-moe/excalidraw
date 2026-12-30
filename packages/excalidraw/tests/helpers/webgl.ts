import { act, waitFor } from "@testing-library/react";
import { vi } from "vitest";

import { MIME_TYPES } from "@excalidraw/common";

import type { FileId } from "@excalidraw/element/types";

import { FLOATS_PER_QUAD } from "../../renderer/webgl/program";
import {
  mockBoundingClientRect,
  restoreOriginalGetBoundingClientRect,
  unmountComponent,
} from "../test-utils";

import { API } from "./api";

import type { WebGLBackend } from "../../renderer/webgl/webglBackend";

const { h } = window;

const SIGNALED = 0x9119;

/** Takes every call, and says that all went well. */
export const createGL = (canvas: HTMLCanvasElement) => {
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

export type Job = { type: string; [key: string]: any };

/** Answers each job as the worker does, with empty pictures. */
export class FakeWorker {
  static jobs: Job[] = [];
  static isBroken = false;
  /** what the header of a file says, null for nothing */
  static info: object | null = null;
  /** px of each file */
  static natural = 4000;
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
            FakeWorker.info,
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
      : {
          type: "decoded",
          ...picture(
            job.id,
            Math.min(FakeWorker.natural, Math.ceil(job.size)),
            FakeWorker.natural,
          ),
        };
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

export const getBackend = () =>
  h.app.canvasLayers.backend as WebGLBackend | null;

/** what the last list draws */
export const getQuads = () => {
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
export const getTextures = () =>
  (getBackend() as any).list.batches.flatMap(
    ({ textures }: { textures: unknown[] }) => textures,
  );

export const settle = () =>
  waitFor(() => {
    const stats = getBackend()!.getStats();
    expect(stats.pending).toBe(0);
    expect(stats.missing).toBe(0);
  });

export const addPhoto = (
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

/** Each test gets a browser with WebGL2 and workers, both fake. */
export const useFakeWebGL = () => {
  const fake = {
    contexts: [] as ReturnType<typeof createGL>[],
    hasWebGL2: true,
  };
  const { prototype } = HTMLCanvasElement;
  const { getContext } = prototype;

  beforeEach(() => {
    fake.contexts = [];
    fake.hasWebGL2 = true;
    FakeWorker.jobs = [];
    FakeWorker.isBroken = false;
    FakeWorker.info = { type: MIME_TYPES.jpg, width: 4000, height: 4000 };
    FakeWorker.natural = 4000;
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
      if (!fake.hasWebGL2) {
        return null;
      }
      const context = createGL(this);
      fake.contexts.push(context);
      return context.gl;
    } as any;
  });

  afterEach(() => {
    unmountComponent();
    expect(fake.contexts.flatMap(({ faults }) => faults)).toEqual([]);
    prototype.getContext = getContext;
    restoreOriginalGetBoundingClientRect();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  return fake;
};
