import { GifDecoder, readGifIndex } from "./gifDecoder";

import type { GifIndex, GifPictureLimit } from "./gifDecoder";

/** what the page asks a worker for */
export type GifRequest = { requestId: number } & (
  | { type: "index"; blob: Blob }
  | {
      type: "decode";
      gifId: number;
      /** with the first request for a GIF, and when the file is another one */
      file?: { blob: Blob; index: GifIndex };
      frame: number;
      limit: GifPictureLimit;
    }
  | { type: "trim"; gifId: number; limit: GifPictureLimit }
  /** forgets the GIF */
  | { type: "close"; gifId: number }
);

/** `pixels` where the browser has no `ImageBitmap` */
export type GifFrameData = ImageBitmap | { pixels: ArrayBuffer };

export type GifResponse = { requestId: number } & (
  | { type: "index"; index: GifIndex }
  | { type: "frame"; data: GifFrameData }
  /** it still works on it */
  | { type: "progress" }
  | { type: "done" }
  | { type: "error"; message: string }
);

/** ms between two signs of life */
const PROGRESS_INTERVAL = 1_000;

/**
 * MyOC: the side of the decoder that runs in a worker. It does one thing after the
 * other, and gives each frame away as soon as it has it.
 */
export class GifHost {
  private gifs = new Map<number, { decoder: GifDecoder; index: GifIndex }>();
  private last: Promise<void> = Promise.resolve();

  constructor(
    private respond: (response: GifResponse, transfer: Transferable[]) => void,
  ) {}

  handle(request: GifRequest) {
    this.last = this.last.then(async () => {
      const { requestId } = request;
      try {
        let last = performance.now();
        const [result, transfer] = await this.run(request, () => {
          const now = performance.now();
          if (now - last > PROGRESS_INTERVAL) {
            last = now;
            this.respond({ requestId, type: "progress" }, []);
          }
        });
        this.respond({ requestId, ...result } as GifResponse, transfer);
      } catch (error) {
        this.respond(
          {
            requestId,
            type: "error",
            message: error instanceof Error ? error.message : String(error),
          },
          [],
        );
      }
    });
  }

  /** frees all */
  close() {
    this.gifs.forEach(({ decoder }) => decoder.free());
    this.gifs.clear();
  }

  private async run(
    request: GifRequest,
    onProgress: () => void,
  ): Promise<[object, Transferable[]]> {
    if (request.type === "index") {
      return [
        { type: "index", index: await readGifIndex(request.blob, onProgress) },
        [],
      ];
    }
    const { gifId } = request;
    if (request.type === "close") {
      this.gifs.get(gifId)?.decoder.free();
      this.gifs.delete(gifId);
      return [{ type: "done" }, []];
    }
    if (request.type === "trim") {
      this.gifs.get(gifId)?.decoder.trim(request.limit);
      return [{ type: "done" }, []];
    }
    if (request.file) {
      const { blob, index } = request.file;
      this.gifs.get(gifId)?.decoder.free();
      this.gifs.set(gifId, { decoder: new GifDecoder(blob, index), index });
    }
    const gif = this.gifs.get(gifId);
    if (!gif) {
      throw new Error("The worker does not have this GIF");
    }
    const pixels = await gif.decoder.decode(
      request.frame,
      request.limit,
      onProgress,
    );
    const data = await toFrameData(pixels, gif.index);
    return [{ type: "frame", data }, ["pixels" in data ? data.pixels : data]];
  }
}

const toFrameData = async (
  pixels: Uint8ClampedArray,
  { width, height }: GifIndex,
): Promise<GifFrameData> => {
  if (typeof createImageBitmap === "undefined") {
    return { pixels: pixels.slice().buffer as ArrayBuffer };
  }
  const bitmap: ImageBitmap | null = await createImageBitmap(
    new ImageData(pixels as Uint8ClampedArray<ArrayBuffer>, width, height),
  );
  if (!bitmap) {
    // WebKit
    throw new Error("No memory is left for a frame of the GIF");
  }
  return bitmap;
};
