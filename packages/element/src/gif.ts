import { isInitializedImageElement } from "./typeChecks";

import type {
  ExcalidrawGifCache,
  ExcalidrawGifPlayback,
  ExcalidrawImageElement,
  FileId,
  NonDeletedExcalidrawElement,
} from "./types";

export { configureGifWorkerUrl } from "./gifWorkers";

export type GifDecodeStatus = "pending" | "success" | "error" | "deferred";

type GifImageCache = Map<
  FileId,
  {
    gifDecodeStatus?: GifDecodeStatus;
    gif?: ExcalidrawGifCache;
  }
>;

type ImageCacheEntry = NonNullable<ReturnType<GifImageCache["get"]>>;

export const createGifPlaybackMetadata = (
  opts: { playing?: boolean } = {},
): ExcalidrawGifPlayback => ({
  frameIndex: 0,
  speed: 1,
  playing: opts.playing ?? false,
});

/** `undefined` when the frame is not in memory: the still image shows then */
export const getGifRenderFrame = (
  element: ExcalidrawImageElement,
  cacheEntry: ImageCacheEntry | null | undefined,
  /** the frame that shows now, when it is not the one of the element */
  runtimeFrameIndex?: number,
) => {
  return cacheEntry?.gif?.frames[
    runtimeFrameIndex ?? element.gifPlayback?.frameIndex ?? 0
  ];
};

export const hasActiveGifDecode = (
  visibleElements: readonly NonDeletedExcalidrawElement[],
  imageCache: GifImageCache,
) =>
  visibleElements.some((element) => {
    if (!isInitializedImageElement(element)) {
      return false;
    }
    const cacheEntry = imageCache.get(element.fileId);
    return (
      cacheEntry?.gifDecodeStatus === "pending" &&
      !cacheEntry.gif?.frames.length
    );
  });

export const hasPlayableGif = (
  visibleElements: readonly NonDeletedExcalidrawElement[],
  imageCache: GifImageCache,
) =>
  visibleElements.some(
    (element) =>
      isInitializedImageElement(element) &&
      element.gifPlayback?.playing &&
      imageCache.get(element.fileId)?.gif?.frames.length,
  );
