import { act } from "@testing-library/react";
import { vi } from "vitest";

/** jsdom has no workers */
export class FakeImageWorker {
  static instances: FakeImageWorker[] = [];
  static failsToStart = false;

  /** workers with a job, in the order in which the jobs started */
  static get busy() {
    return this.instances.filter((worker) => worker.job);
  }

  static install() {
    this.instances = [];
    this.failsToStart = false;
    vi.stubGlobal("Worker", FakeImageWorker);
    URL.createObjectURL = vi.fn(() => "blob:worker");
    URL.revokeObjectURL = vi.fn();
  }

  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  job: { blob: Blob; steps: any[] } | null = null;
  terminate = vi.fn(() => {
    this.job = null;
  });

  constructor() {
    if (FakeImageWorker.failsToStart) {
      throw new Error("denied");
    }
    FakeImageWorker.instances.push(this);
  }

  postMessage(job: { blob: Blob; steps: any[] }) {
    this.job = job;
    // `busy` is in start order
    FakeImageWorker.instances = [
      ...FakeImageWorker.instances.filter((worker) => worker !== this),
      this,
    ];
  }

  finish(width = 100, height = 100) {
    const bitmap = Object.assign(
      new (ImageBitmap as unknown as {
        new (width: number, height: number): ImageBitmap;
      })(width, height),
      { close: vi.fn() },
    );
    this.reply({ bitmap });
    return bitmap;
  }

  fail() {
    this.reply({ error: "cannot decode" });
  }

  private reply(data: unknown) {
    this.job = null;
    act(() => this.onmessage!({ data }));
  }
}

export const createLoadedImage = (width = 4000, height = 3000) =>
  Object.defineProperties(document.createElement("img"), {
    naturalWidth: { value: width },
    naturalHeight: { value: height },
  }) as HTMLImageElement;

/** the names of the files that the workers decode now */
export const getJobNames = () =>
  FakeImageWorker.busy.map(({ job }) => (job!.blob as File).name);
