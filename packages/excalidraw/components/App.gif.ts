import {
  gifFrames,
  isInitializedImageElement,
  ShapeCache,
} from "@excalidraw/element";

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
  /** Until the next frame is due, there is only a timer. The step itself comes in
      an animation frame, together with all others that are due then. */
  private wake: {
    /** `null` once the animation frame is asked for */
    dueAt: number | null;
    /** the timers of a window that has closed never end */
    window: Window;
    cancel: () => void;
  } | null = null;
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
    this.cancelWake();
    this.runtimeState.clear();
    this.shownFrames.clear();
    gifFrames.leave(this);
  };

  /** The one place that decides whether GIFs may play now. Call `ensureLoop` when
      the answer changes. */
  private mayPlay() {
    return !this.app.unmounted && !this.isInBackground;
  }

  /** the elements that can play: a hidden spoilered GIF does not, and one that
      is out of view does not. Its metadata and runtime frame stay as they are,
      so it resumes where it was when it shows again. */
  private getPlayableElements = () => {
    if (!this.mayPlay()) {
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
        demand = { gif, shown: [], held: [], playing: [], isSelected: false };
        demands.set(gif, demand);
      }
      const frame = this.getFrameOf(element, gif);
      demand.shown.push(frame);
      const shownFrame = this.shownFrames.get(element.id);
      if (gif.frames[frame]) {
        shownFrames.set(element.id, frame);
        // the still image is the same as the first frame
        if (shownFrame !== frame && (frame || shownFrame !== undefined)) {
          // it came while the element was out of view
          this.redraw(element);
        }
      } else if (shownFrame !== undefined && gif.frames[shownFrame]) {
        demand.held!.push(shownFrame);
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
    const elements = this.getPlayableElements();
    for (const element of elements) {
      if (
        app.imageCache.get(element.fileId)?.gif === gif &&
        this.getFrameOf(element, gif) === frame &&
        this.shownFrames.get(element.id) !== frame
      ) {
        this.shownFrames.set(element.id, frame);
        this.redraw(element);
      }
    }
    // a GIF could be waiting for it
    this.schedule(elements);
  };

  private redraw(element: ExcalidrawImageElement) {
    ShapeCache.delete(element);
    this.app.imagePlaceholderUpdateEmitter.trigger(
      element.gifPlayback?.playing ? "frame" : "content",
    );
  }

  /** the frame that should show: a host can give a number past the end */
  private getFrameOf(element: ExcalidrawImageElement, gif: ExcalidrawGifCache) {
    return Math.min(this.getFrameIndex(element) ?? 0, gif.frames.length - 1);
  }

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
    this.cancelWake();
    const demands = new Map<ExcalidrawGifCache, GifDemand>();
    for (const element of elements) {
      const gif = this.app.imageCache.get(element.fileId)?.gif;
      const frame = this.shownFrames.get(element.id);
      if (gif && frame !== undefined) {
        const demand = demands.get(gif) ?? { gif, shown: [], playing: [] };
        demand.shown.push(frame);
        demands.set(gif, demand);
      }
    }
    gifFrames.show(this, [...demands.values()]);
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
    const gif = element.fileId && this.app.imageCache.get(element.fileId)?.gif;
    if (!gif) {
      return this.getFrameIndex(element);
    }
    const frame = this.getFrameOf(element, gif);
    return gif.frames[frame]
      ? frame
      : this.shownFrames.get(element.id) ?? frame;
  };

  setFrameIndex = (element: ExcalidrawImageElement, frameIndex: number) => {
    this.runtimeState.set(element.id, {
      frameIndex,
      lastFrameTime: performance.now(),
    });
    if (this.wake) {
      // this frame can be shorter than the one before
      this.wakeAt(-Infinity);
    }
  };

  /** Call it when something changed that GIFs depend on, e.g. the view. */
  ensureLoop = () => {
    if (!this.mayPlay()) {
      this.cancelWake();
      return;
    }
    const elements = this.getPlayableElements();
    this.requestFrames(elements);
    this.schedule(elements);
  };

  private getPlaying(elements: ReturnType<typeof this.getPlayableElements>) {
    const now = performance.now();
    return elements.flatMap((element) => {
      const gif = this.app.imageCache.get(element.fileId)?.gif;
      if (!element.gifPlayback?.playing || !gif || gif.frames.length < 2) {
        return [];
      }
      let state = this.runtimeState.get(element.id);
      if (!state) {
        state = {
          frameIndex: this.getFrameOf(element, gif),
          lastFrameTime: now,
        };
        this.runtimeState.set(element.id, state);
      }
      // the file can be another one now, with fewer frames
      state.frameIndex = this.getFrameOf(element, gif);
      const nextFrame = (state.frameIndex + 1) % gif.frames.length;
      return [
        {
          element,
          gif,
          state,
          nextFrame,
          // without it, the GIF is late: `onGifFrame` tells when it is there
          dueAt: gif.frames[nextFrame]
            ? this.getDueTime(element, gif)
            : Infinity,
        },
      ];
    });
  }

  /** Sleeps until the first of the next frames is due. */
  private schedule(elements: ReturnType<typeof this.getPlayableElements>) {
    this.wakeAt(
      Math.min(...this.getPlaying(elements).map(({ dueAt }) => dueAt)),
    );
  }

  private wakeAt(dueAt: number) {
    const { ownerWindow } = this.app;
    if (
      dueAt !== Infinity &&
      this.wake?.window === ownerWindow &&
      // a step that comes anyway looks again when the next one is due
      (this.wake.dueAt === null || this.wake.dueAt === dueAt)
    ) {
      return;
    }
    this.cancelWake();
    if (dueAt === Infinity) {
      return;
    }
    const requestStep = () => {
      const id = ownerWindow.requestAnimationFrame(this.step);
      this.wake = {
        dueAt: null,
        window: ownerWindow,
        cancel: () => ownerWindow.cancelAnimationFrame(id),
      };
    };
    const delay = dueAt - performance.now();
    if (delay <= 0) {
      requestStep();
      return;
    }
    const timer = ownerWindow.setTimeout(requestStep, delay);
    this.wake = {
      dueAt,
      window: ownerWindow,
      cancel: () => ownerWindow.clearTimeout(timer),
    };
  }

  private cancelWake() {
    this.wake?.cancel();
    this.wake = null;
  }

  /** All frames that are due now take one draw. */
  private step = () => {
    this.wake = null;
    const elements = this.getPlayableElements();
    const now = performance.now();
    let hasNewFrame = false;
    for (const item of this.getPlaying(elements)) {
      const { element, gif, state, nextFrame, dueAt } = item;
      if (dueAt > now) {
        continue;
      }
      state.frameIndex = nextFrame;
      // The screen shows it a bit late, which must not add up. When it is later
      // than a whole frame, the GIF plays slower and does not hurry after it.
      state.lastFrameTime =
        now - dueAt < this.getFrameTime(element, gif, nextFrame) ? dueAt : now;
      this.shownFrames.set(element.id, nextFrame);
      ShapeCache.delete(element);
      hasNewFrame = true;
    }
    if (hasNewFrame) {
      this.requestFrames(elements);
      this.app.imagePlaceholderUpdateEmitter.trigger("frame");
    }
    this.schedule(elements);
  };
}
