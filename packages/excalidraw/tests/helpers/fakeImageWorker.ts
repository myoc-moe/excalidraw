import { act } from "@testing-library/react";
import { vi } from "vitest";

const createBitmap = (width: number, height: number) =>
  Object.assign(
    new (ImageBitmap as unknown as {
      new (width: number, height: number): ImageBitmap;
    })(width, height),
    { close: vi.fn() },
  );

/** jsdom has no workers */
export class FakeImageWorker {
  static instances: FakeImageWorker[] = [];
  static failsToStart = false;
  static failsChecks = false;

  /** workers with a job, in the order in which the jobs started */
  static get busy() {
    return this.instances.filter((worker) => worker.job);
  }

  static install() {
    this.instances = [];
    this.failsToStart = false;
    this.failsChecks = false;
    vi.stubGlobal("Worker", FakeImageWorker);
    URL.createObjectURL = vi.fn(() => "blob:worker");
    URL.revokeObjectURL = vi.fn();
  }

  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  job: {
    blob: Blob;
    steps: any[];
    checks?: any[];
    previewSize?: number;
  } | null = null;
  terminate = vi.fn(() => {
    this.job = null;
  });

  constructor() {
    if (FakeImageWorker.failsToStart) {
      throw new Error("denied");
    }
    FakeImageWorker.instances.push(this);
  }

  postMessage(job: NonNullable<FakeImageWorker["job"]>) {
    this.job = job;
    // `busy` is in start order
    FakeImageWorker.instances = [
      ...FakeImageWorker.instances.filter((worker) => worker !== this),
      this,
    ];
  }

  finish(width = 100, height = 100) {
    const bitmap = createBitmap(width, height);
    const checks = this.job!.checks?.filter(
      () => !FakeImageWorker.failsChecks,
    ).map(() => createBitmap(4, 8));
    const preview = this.job!.previewSize
      ? new ImageData(new Uint8ClampedArray(8).fill(255), 2, 1)
      : null;
    this.reply({ bitmap, preview, ...(checks && { checks }) });
    return bitmap;
  }

  /** as WebKit does: null instead of a bitmap. Returns the checks that worked. */
  finishWithoutMemory() {
    const checks = this.job!.checks && [
      createBitmap(4, 8),
      createBitmap(4, 8),
      null,
    ];
    this.reply({ bitmap: null, ...(checks && { checks }) });
    return (checks ?? []).filter((check) => check !== null);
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

/**
 * What a canvas reads from the turned photo that the first workers decode
 * outside Chromium: black at the top, or on the left when the browser does not
 * turn it.
 */
export const mockTurnedPhoto = ({ isUpright }: { isUpright: boolean }) =>
  vi
    .spyOn(CanvasRenderingContext2D.prototype, "getImageData")
    .mockImplementation(((_x: number, _y: number, w: number, h: number) => ({
      data: Uint8ClampedArray.from({ length: w * h * 4 }, (_, index) => {
        if (index % 4 === 3) {
          return 255;
        }
        const pixel = Math.floor(index / 4);
        return (isUpright ? pixel >= (w * h) / 2 : pixel % w >= w / 2)
          ? 255
          : 0;
      }),
    })) as any);

/** the names of the files that the workers decode now */
export const getJobNames = () =>
  FakeImageWorker.busy.map(({ job }) => (job!.blob as File).name);
