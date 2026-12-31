import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ExcalidrawImageElement } from "@excalidraw/element/types";

import { AppGifPlayback } from "./App.gif";

import type App from "./App";

describe("AppGifPlayback", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("keeps runtime frames independent for elements sharing a GIF file", () => {
    const playback = new AppGifPlayback({} as App);
    const first = {
      id: "first-gif-element",
      fileId: "shared-gif-file",
      gifPlayback: { frameIndex: 0, speed: 1, playing: true },
    } as ExcalidrawImageElement;
    const second = {
      id: "second-gif-element",
      fileId: "shared-gif-file",
      gifPlayback: { frameIndex: 0, speed: 1, playing: true },
    } as ExcalidrawImageElement;

    playback.setFrameIndex(first, 1);
    playback.setFrameIndex(second, 2);

    expect(playback.getFrameIndex(first)).toBe(1);
    expect(playback.getFrameIndex(second)).toBe(2);
  });

  describe("MyOC: the loop", () => {
    /** ms between two refreshes of the screen */
    const REFRESH = 1000 / 60;

    const createElement = (
      id: string,
      gifPlayback: Partial<ExcalidrawImageElement["gifPlayback"]> = {},
    ) =>
      ({
        id,
        fileId: id,
        gifPlayback: { frameIndex: 0, speed: 1, playing: true, ...gifPlayback },
        status: "saved",
        type: "image",
      } as ExcalidrawImageElement);

    const setup = (delays: number[][], elements?: ExcalidrawImageElement[]) => {
      elements ??= delays.map((_, i) => createElement(`gif${i}`));
      const triggerUpdate = vi.fn();
      const onDraw = vi.fn();
      const gifs = delays.map((delays) => ({
        frames: delays.map(() => ({} as any)),
        delays,
        width: 10,
        height: 10,
      }));
      const app = {
        unmounted: false,
        ownerWindow: window,
        visibleElements: elements,
        state: { selectedElementIds: {} },
        spoilers: { isImageSpoilerHidden: () => false },
        scene: { getNonDeletedElements: () => elements, triggerUpdate },
        imageCache: new Map(gifs.map((gif, i) => [`gif${i}`, { gif }])),
        imagePlaceholderUpdateEmitter: { trigger: onDraw },
      };
      const requestFrame = vi.spyOn(window, "requestAnimationFrame");
      const playback = new AppGifPlayback(app as unknown as App);
      return {
        app,
        elements,
        gifs,
        onDraw,
        playback,
        requestFrame,
        triggerUpdate,
      };
    };

    beforeEach(() => {
      vi.useFakeTimers({
        toFake: [
          "performance",
          "setTimeout",
          "clearTimeout",
          "requestAnimationFrame",
          "cancelAnimationFrame",
        ],
      });
      // fake timers have a refresh each 16 ms
      vi.advanceTimersByTime(3);
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("redraws a new frame without a document update", () => {
      const { playback, elements, onDraw, triggerUpdate } = setup([[50, 50]]);
      playback.ensureLoop();
      vi.advanceTimersByTime(50 + REFRESH);
      expect(playback.getFrameIndex(elements[0])).toBe(1);
      expect(onDraw).toHaveBeenCalledOnce();
      expect(triggerUpdate).not.toHaveBeenCalled();
      playback.stop();
    });

    it("sleeps until the next frame is due", () => {
      const { playback, onDraw, requestFrame } = setup([Array(5).fill(100)]);
      playback.ensureLoop();
      vi.advanceTimersByTime(90);
      expect(requestFrame).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
      expect(onDraw).toHaveBeenCalledTimes(10);
      expect(requestFrame).toHaveBeenCalledTimes(10);
      playback.stop();
      vi.advanceTimersByTime(1000);
      expect(requestFrame).toHaveBeenCalledTimes(10);
      expect(vi.getTimerCount()).toBe(0);
    });

    it("keeps the speed of each GIF over a minute", () => {
      const { playback, elements } = setup([
        Array(1000).fill(70),
        Array(10000).fill(20),
        Array(1000).fill(110),
      ]);
      playback.ensureLoop();
      vi.advanceTimersByTime(60_000);
      const frames = elements.map(playback.getFrameIndex) as number[];
      [70, 20, 110].forEach((delay, i) => {
        expect(Math.abs(frames[i] - 60_000 / delay)).toBeLessThanOrEqual(2);
      });
      playback.stop();
    });

    it("draws once for GIFs that are due in the same refresh", () => {
      const { playback, onDraw, requestFrame } = setup([
        [100, 100],
        [103, 103],
        [106, 106],
      ]);
      playback.ensureLoop();
      // refreshes come at 96 and 112 ms, the timers started at 3 ms
      vi.advanceTimersByTime(112 - 3);
      expect(onDraw).toHaveBeenCalledTimes(1);
      expect(requestFrame).toHaveBeenCalledTimes(1);
      playback.stop();
    });

    it("waits for a late frame without work, and shows it at once", () => {
      const { playback, elements, gifs, requestFrame } = setup([[50, 50, 50]]);
      const [frame] = gifs[0].frames.splice(1, 1, undefined);
      playback.ensureLoop();
      vi.advanceTimersByTime(500);
      expect(requestFrame).not.toHaveBeenCalled();
      expect(vi.getTimerCount()).toBe(0);

      gifs[0].frames[1] = frame;
      playback.onGifFrame(gifs[0], 1);
      vi.advanceTimersByTime(REFRESH);
      expect(playback.getFrameIndex(elements[0])).toBe(1);
      // it does not hurry after the time that it has lost
      vi.advanceTimersByTime(45);
      expect(playback.getFrameIndex(elements[0])).toBe(1);
      playback.stop();
    });

    it("wakes up for a new speed, play, pause and another view", () => {
      const { app, playback, elements } = setup([Array(100).fill(10_000)]);
      const [element] = elements;
      const change = (gifPlayback: object) => {
        Object.assign(element.gifPlayback!, gifPlayback);
        playback.ensureLoop();
      };
      playback.ensureLoop();
      vi.advanceTimersByTime(1000);
      expect(playback.getFrameIndex(element)).toBe(0);
      change({ speed: 100 });
      vi.advanceTimersByTime(REFRESH);
      expect(playback.getFrameIndex(element)).toBe(1);

      change({ playing: false });
      expect(vi.getTimerCount()).toBe(0);
      change({ playing: true });
      vi.advanceTimersByTime(100 + REFRESH);
      expect(playback.getFrameIndex(element)).toBe(2);

      app.visibleElements = [];
      playback.ensureLoop();
      expect(vi.getTimerCount()).toBe(0);
      app.visibleElements = elements;
      playback.ensureLoop();
      vi.advanceTimersByTime(100 + REFRESH);
      expect(playback.getFrameIndex(element)).toBe(3);
      playback.stop();
    });

    it("wakes up for a chosen frame that is shorter", () => {
      const { playback, elements } = setup([[10_000, 50, 10_000]]);
      playback.ensureLoop();
      vi.advanceTimersByTime(1000);
      playback.setFrameIndex(elements[0], 1);
      vi.advanceTimersByTime(50 + 2 * REFRESH);
      expect(playback.getFrameIndex(elements[0])).toBe(2);
      playback.stop();
    });

    it("plays another file with fewer frames", () => {
      const { playback, elements, gifs } = setup([[50, 50, 50, 50]]);
      playback.setFrameIndex(elements[0], 9);
      // the decoder loads the last frame and the first one
      gifs[0].frames.fill(undefined, 1, 3);
      playback.ensureLoop();
      vi.advanceTimersByTime(50 + REFRESH);
      expect(playback.getFrameIndex(elements[0])).toBe(0);
      playback.stop();
    });

    it("stops in the background, and goes on at once", () => {
      const { playback, elements } = setup([Array(100).fill(100)]);
      playback.ensureLoop();
      vi.advanceTimersByTime(50);
      playback.goToBackground();
      expect(vi.getTimerCount()).toBe(0);
      playback.ensureLoop();
      playback.onGifFrame({} as any, 0);
      expect(vi.getTimerCount()).toBe(0);
      vi.advanceTimersByTime(5000);
      playback.comeBack();
      vi.advanceTimersByTime(REFRESH);
      expect(playback.getFrameIndex(elements[0])).toBe(1);
      playback.stop();
    });

    it("goes on when the editor moves to another window", () => {
      const { app, playback, elements } = setup([Array(100).fill(100)]);
      // it closes, so its timers never end
      app.ownerWindow = {
        setTimeout: () => 1,
        clearTimeout: () => {},
      } as any;
      playback.ensureLoop();
      app.ownerWindow = window;
      playback.ensureLoop();
      vi.advanceTimersByTime(100 + REFRESH);
      expect(playback.getFrameIndex(elements[0])).toBe(1);
      playback.stop();
    });
  });
});
