import {
  createGifPlaybackMetadata,
  gifFrames,
  hasPlayableGif,
  isInitializedImageElement,
  newElementWith,
  ShapeCache,
} from "@excalidraw/element";
import { MIME_TYPES } from "@excalidraw/common";

import type { GifDemand } from "@excalidraw/element";
import type {
  ExcalidrawGifCache,
  ExcalidrawImageElement,
  FileId,
  InitializedExcalidrawImageElement,
  NonDeleted,
} from "@excalidraw/element/types";

import type App from "./App";

export class AppGifPlayback {
  private playbackRaf: number | null = null;
  private runtimeState = new Map<
    ExcalidrawImageElement["id"],
    { frameIndex: number; lastFrameTime: number }
  >();
  /** The frame that each element on screen shows. It stays until the one that
      should show is in memory. */
  private shownFrames = new Map<ExcalidrawImageElement["id"], number>();
  private isInBackground = false;

  constructor(private app: App) {}

  stop = () => {
    if (this.playbackRaf !== null) {
      cancelAnimationFrame(this.playbackRaf);
      this.playbackRaf = null;
    }
    this.runtimeState.clear();
    this.shownFrames.clear();
    gifFrames.leave(this);
  };

  /** the elements that can play: a hidden spoilered GIF does not, and one that
      is out of view does not. Its metadata and runtime frame stay as they are,
      so it resumes where it was when it shows again. */
  private getPlayableElements = () => {
    if (this.isInBackground) {
      return [];
    }
    const visibleIds = new Set(this.app.visibleElements.map(({ id }) => id));
    return this.app.scene
      .getNonDeletedElements()
      .flatMap((element) =>
        visibleIds.has(element.id) &&
        isInitializedImageElement(element) &&
        !this.app.spoilers.isImageSpoilerHidden(element)
          ? [element as NonDeleted<InitializedExcalidrawImageElement>]
          : [],
      );
  };

  /** Asks for the frames that the elements on screen show now, and for the next
      ones of those that play. */
  private requestFrames(elements = this.getPlayableElements()) {
    const { imageCache, state } = this.app;
    const demands = new Map<ExcalidrawGifCache, GifDemand>();
    const shownFrames = new Map<ExcalidrawImageElement["id"], number>();
    for (const element of elements) {
      const gif = imageCache.get(element.fileId)?.gif;
      if (!gif) {
        continue;
      }
      let demand = demands.get(gif);
      if (!demand) {
        demand = { gif, shown: [], playing: [], isSelected: false };
        demands.set(gif, demand);
      }
      const frame = this.getFrameIndex(element) ?? 0;
      demand.shown.push(frame);
      const shownFrame = this.shownFrames.get(element.id);
      if (gif.frames[frame]) {
        shownFrames.set(element.id, frame);
      } else if (shownFrame !== undefined && gif.frames[shownFrame]) {
        demand.shown.push(shownFrame);
        shownFrames.set(element.id, shownFrame);
      }
      if (element.gifPlayback?.playing) {
        demand.playing.push({ frame, dueAt: this.getDueTime(element, gif) });
      }
      demand.isSelected ||= !!state.selectedElementIds[element.id];
    }
    this.shownFrames = shownFrames;
    gifFrames.show(
      this,
      [...demands.values()],
      new Set(
        [...imageCache.values()].flatMap(({ gif }) => (gif ? [gif] : [])),
      ),
    );
  }

  /** a frame that was asked for has come */
  onGifFrame = (gif: ExcalidrawGifCache, frame: number) => {
    const { app } = this;
    let isShown = false;
    let isPlaying = false;
    for (const element of this.getPlayableElements()) {
      if (
        app.imageCache.get(element.fileId)?.gif === gif &&
        (this.getFrameIndex(element) ?? 0) === frame &&
        this.shownFrames.get(element.id) !== frame
      ) {
        this.shownFrames.set(element.id, frame);
        ShapeCache.delete(element);
        isShown = true;
        isPlaying ||= !!element.gifPlayback?.playing;
      }
    }
    if (isShown) {
      app.imagePlaceholderUpdateEmitter.trigger(
        isPlaying ? "frame" : "content",
      );
    }
  };

  /** The browser has emptied all pictures. The still images show until the
      frames are there again. */
  reloadFrames = (delay: number) => {
    this.shownFrames.clear();
    gifFrames.forget(this, delay);
  };

  /** A page in the background keeps only the frames that show. */
  goToBackground = () => {
    const elements = this.getPlayableElements();
    this.isInBackground = true;
    gifFrames.show(
      this,
      elements.flatMap((element) => {
        const gif = this.app.imageCache.get(element.fileId)?.gif;
        const frame = this.shownFrames.get(element.id);
        return gif && frame !== undefined
          ? [{ gif, shown: [frame], playing: [] }]
          : [];
      }),
    );
    gifFrames.freeUnseen();
  };

  comeBack = () => {
    this.isInBackground = false;
    this.ensureLoop();
  };

  private getDueTime(element: ExcalidrawImageElement, gif: ExcalidrawGifCache) {
    const state = this.runtimeState.get(element.id);
    return (
      (state?.lastFrameTime ?? performance.now()) +
      this.getFrameTime(element, gif, state?.frameIndex ?? 0)
    );
  }

  private getFrameTime(
    { gifPlayback }: ExcalidrawImageElement,
    gif: ExcalidrawGifCache,
    frame: number,
  ) {
    return (gif.delays[frame] ?? 100) / Math.max(gifPlayback?.speed || 1, 0.1);
  }

  /** a shown file restarts the frame timer, so the first frame after the
      pause does not jump */
  resetFrameTimers = (fileIds: ReadonlySet<FileId>) => {
    const now = performance.now();
    for (const element of this.app.scene.getNonDeletedElements()) {
      const state =
        isInitializedImageElement(element) && fileIds.has(element.fileId)
          ? this.runtimeState.get(element.id)
          : undefined;
      if (state) {
        state.lastFrameTime = now;
      }
    }
  };

  getFrameIndex = (element: ExcalidrawImageElement) =>
    element.gifPlayback?.playing
      ? this.runtimeState.get(element.id)?.frameIndex ??
        element.gifPlayback.frameIndex
      : element.gifPlayback?.frameIndex;

  /** the frame to draw: the one before, while a new one is on its way */
  getShownFrameIndex = (element: ExcalidrawImageElement) => {
    const frame = this.getFrameIndex(element);
    const gif = element.fileId && this.app.imageCache.get(element.fileId)?.gif;
    return gif && !gif.frames[frame ?? 0]
      ? this.shownFrames.get(element.id) ?? frame
      : frame;
  };

  setFrameIndex = (element: ExcalidrawImageElement, frameIndex: number) => {
    this.runtimeState.set(element.id, {
      frameIndex,
      lastFrameTime: performance.now(),
    });
  };

  /** Call it when something changed that GIFs depend on, e.g. the view. */
  ensureLoop = () => {
    if (this.app.unmounted || this.isInBackground) {
      return;
    }

    const elements = this.getPlayableElements();
    this.requestFrames(elements);
    if (
      this.playbackRaf !== null ||
      !hasPlayableGif(elements, this.app.imageCache)
    ) {
      return;
    }

    this.playbackRaf = requestAnimationFrame(this.tick);
  };

  createPlaceholderDecodeState = (
    placeholderImageElement: ExcalidrawImageElement,
    imageFile: File,
  ) => {
    if (imageFile.type !== MIME_TYPES.gif) {
      return null;
    }

    const placeholderGifFileId = placeholderImageElement.id as FileId;
    this.app.imageCache.set(placeholderGifFileId, {
      image: new Promise<HTMLImageElement>(() => {}),
      mimeType: MIME_TYPES.gif,
      gifDecodeStatus: "pending",
    });

    const gifPlaceholder = newElementWith(placeholderImageElement, {
      fileId: placeholderGifFileId,
      gifPlayback: createGifPlaybackMetadata({ playing: true }),
    });
    this.app.scene.replaceAllElements(
      this.app.scene
        .getElementsIncludingDeleted()
        .map((element) =>
          element.id === gifPlaceholder.id ? gifPlaceholder : element,
        ),
    );
    this.app.imagePlaceholderUpdateEmitter.trigger();

    return placeholderGifFileId;
  };

  ensureElementPlaybackMetadata = (
    element: NonDeleted<InitializedExcalidrawImageElement>,
    opts: { playing?: boolean } = {},
  ): NonDeleted<InitializedExcalidrawImageElement> => {
    const shouldUseExisting =
      element.gifPlayback &&
      (opts.playing === undefined ||
        element.gifPlayback.playing === opts.playing);

    return shouldUseExisting
      ? element
      : newElementWith(element, {
          gifPlayback: element.gifPlayback
            ? {
                ...element.gifPlayback,
                playing: opts.playing ?? element.gifPlayback.playing,
              }
            : createGifPlaybackMetadata(opts),
        });
  };

  removePlaceholderDecodeState = (placeholderGifFileId: FileId | null) => {
    if (placeholderGifFileId) {
      this.app.imageCache.delete(placeholderGifFileId);
    }
  };

  private tick = () => {
    this.playbackRaf = null;

    if (this.app.unmounted) {
      return;
    }

    const now = performance.now();
    let didAdvanceFrame = false;
    let shouldContinue = false;

    const elements = this.getPlayableElements();
    for (const element of elements) {
      if (!element.gifPlayback?.playing) {
        continue;
      }

      const gif = this.app.imageCache.get(element.fileId)?.gif;
      if (!gif || gif.frames.length < 2) {
        continue;
      }

      shouldContinue = true;

      const runtimeState = this.runtimeState.get(element.id) ?? {
        frameIndex: element.gifPlayback.frameIndex,
        lastFrameTime: now,
      };
      this.runtimeState.set(element.id, runtimeState);
      const nextFrameIndex = (runtimeState.frameIndex + 1) % gif.frames.length;

      if (
        now - runtimeState.lastFrameTime >=
          this.getFrameTime(element, gif, runtimeState.frameIndex) &&
        // else it is late, and the GIF plays slower
        gif.frames[nextFrameIndex]
      ) {
        runtimeState.frameIndex = nextFrameIndex;
        runtimeState.lastFrameTime = now;
        this.shownFrames.set(element.id, nextFrameIndex);
        ShapeCache.delete(element);
        didAdvanceFrame = true;
      }
    }

    if (didAdvanceFrame) {
      this.requestFrames(elements);
      this.app.imagePlaceholderUpdateEmitter.trigger("frame");
    }

    if (shouldContinue) {
      this.playbackRaf = requestAnimationFrame(this.tick);
    }
  };
}
