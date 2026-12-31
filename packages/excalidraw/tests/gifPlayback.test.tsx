import { MIME_TYPES } from "@excalidraw/common";
import {
  configureGifWorkerUrl,
  getGifRenderFrame,
  gifFrames,
} from "@excalidraw/element";

import type {
  ExcalidrawGifCache,
  ExcalidrawImageElement,
  FileId,
  GifFrame,
} from "@excalidraw/element/types";

import { encodeGif } from "../../element/tests/encodeGif";
import { Excalidraw, exportToCanvas } from "../index";

import { API } from "./helpers/api";
import { createLoadedImage } from "./helpers/fakeImageWorker";
import { mockMultipleHTMLImageElements } from "./helpers/mocks";
import { act, render, unmountComponent } from "./test-utils";

// MyOC: only the GIFs on screen play, and a frame that is not in memory yet
// never shows as another one.

const { h } = window;

const GIF = "gif" as FileId;

const createElement = (
  gifPlayback: Partial<ExcalidrawImageElement["gifPlayback"]> = {},
  props: Partial<ExcalidrawImageElement> = {},
) =>
  API.createElement({
    type: "image",
    id: "gif-element",
    fileId: GIF,
    status: "saved",
    x: 100,
    y: 100,
    width: 200,
    height: 200,
    gifPlayback: { frameIndex: 0, speed: 1, playing: true, ...gifPlayback },
    ...props,
  } as any) as unknown as ExcalidrawImageElement;

/** a GIF whose frames come only when the test sets them */
const createHeldGif = (count: number): ExcalidrawGifCache => ({
  frames: Array.from({ length: count }, () => undefined),
  delays: Array(count).fill(50),
  width: 100,
  height: 100,
});

const setGif = (gif: ExcalidrawGifCache) =>
  h.app.imageCache.set(GIF, {
    image: createLoadedImage(100, 100),
    mimeType: MIME_TYPES.gif,
    gif,
    gifDecodeStatus: "success",
  });

const getElement = () => h.elements[0] as ExcalidrawImageElement;
const getShown = () =>
  getGifRenderFrame(
    getElement(),
    h.app.imageCache.get(GIF),
    h.app.gifPlayback.getShownFrameIndex(getElement()),
  );
const createFrame = () => document.createElement("canvas") as GifFrame;
const wait = (ms: number) =>
  act(() => new Promise((resolve) => setTimeout(resolve, ms)));

const setup = async () => {
  await render(<Excalidraw />);
  API.setAppState({ width: 1000, height: 800, scrollX: 0, scrollY: 0 });
  return vi.fn();
};

describe("GIFs on the canvas", () => {
  afterEach(() => {
    unmountComponent();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("does not draw again and again when the only GIF is out of view", async () => {
    const onDraw = await setup();
    const gif = createHeldGif(3);
    gif.frames = [0, 1, 2].map(createFrame);
    setGif(gif);
    API.setElements([createElement()]);
    h.app.imagePlaceholderUpdateEmitter.on(onDraw);
    await wait(300);
    expect(onDraw.mock.calls.length).toBeGreaterThan(2);

    // far away
    API.setAppState({ scrollX: 5000 });
    await wait(50);
    onDraw.mockClear();
    const frame = h.app.getGifPlaybackFrameIndex(getElement());
    const requestFrame = vi.spyOn(window, "requestAnimationFrame");
    await wait(300);
    expect(onDraw).not.toHaveBeenCalled();
    expect(requestFrame).not.toHaveBeenCalled();
    expect(h.app.getGifPlaybackFrameIndex(getElement())).toBe(frame);

    // it goes on when it comes back
    API.setAppState({ scrollX: 0 });
    await wait(300);
    expect(onDraw.mock.calls.length).toBeGreaterThan(2);
  });

  it("plays slower when the next frame is late", async () => {
    await setup();
    const gif = createHeldGif(3);
    gif.frames[0] = createFrame();
    setGif(gif);
    API.setElements([createElement()]);
    await wait(200);
    expect(h.app.getGifPlaybackFrameIndex(getElement())).toBe(0);
    expect(getShown()).toBe(gif.frames[0]);
    gif.frames[1] = createFrame();
    act(() => h.app.gifPlayback.onGifFrame(gif, 1));
    await wait(200);
    expect(h.app.getGifPlaybackFrameIndex(getElement())).toBe(1);
    expect(getShown()).toBe(gif.frames[1]);
  });

  it("shows the frame before until a chosen frame is there", async () => {
    const onDraw = await setup();
    const gif = createHeldGif(5);
    gif.frames[1] = createFrame();
    setGif(gif);
    API.setElements([createElement({ playing: false, frameIndex: 1 })]);
    await wait(20);
    expect(getShown()).toBe(gif.frames[1]);

    act(() => {
      h.app.scene.mutateElement(getElement(), {
        gifPlayback: { playing: false, frameIndex: 4, speed: 1 },
      });
    });
    await wait(20);
    expect(h.app.getGifPlaybackFrameIndex(getElement())).toBe(4);
    expect(getShown()).toBe(gif.frames[1]);

    h.app.imagePlaceholderUpdateEmitter.on(onDraw);
    gif.frames[4] = createFrame();
    act(() => h.app.gifPlayback.onGifFrame(gif, 4));
    expect(getShown()).toBe(gif.frames[4]);
    expect(onDraw).toHaveBeenCalledTimes(1);
  });

  it("shows a frame that came while the GIF was out of view", async () => {
    await setup();
    const gif = createHeldGif(5);
    setGif(gif);
    API.setElements([createElement({ playing: false, frameIndex: 4 })]);
    await wait(20);
    API.setAppState({ scrollX: 5000 });
    await wait(20);
    gif.frames[4] = createFrame();
    act(() => h.app.gifPlayback.onGifFrame(gif, 4));

    const drawImage = vi.spyOn(CanvasRenderingContext2D.prototype, "drawImage");
    API.setAppState({ scrollX: 0 });
    await wait(50);
    expect(drawImage.mock.calls.map(([source]) => source)).toContain(
      gif.frames[4],
    );
  });

  it("plays a GIF whose frame number is past the end", async () => {
    await setup();
    const gif = createHeldGif(3);
    gif.frames = [0, 1, 2].map(createFrame);
    setGif(gif);
    API.setElements([createElement({ frameIndex: 99 })]);
    await wait(150);
    expect(h.app.getGifPlaybackFrameIndex(getElement())).toBeLessThan(3);
  });

  it("goes on by itself when the decoder is late", async () => {
    configureGifWorkerUrl(undefined);
    await setup();
    const gif = await gifFrames.open(createFile());
    gif.delays.fill(20);
    setGif(gif);
    // no frame is there yet, and nothing else changes after this
    API.setElements([createElement()]);
    expect(gif.frames.some(Boolean)).toBe(false);
    await wait(300);
    const onDraw = vi.fn();
    h.app.imagePlaceholderUpdateEmitter.on(onDraw);
    await wait(200);
    expect(onDraw.mock.calls.length).toBeGreaterThan(2);
  });

  it("frees the frames when the editor closes", async () => {
    configureGifWorkerUrl(undefined);
    await setup();
    const gif = await gifFrames.open(createFile());
    setGif(gif);
    API.setElements([createElement()]);
    await act(() =>
      vi.waitFor(() => expect(gif.frames.every(Boolean)).toBe(true)),
    );
    expect(gifFrames.byteLength).toBeGreaterThan(0);
    unmountComponent();
    await vi.waitFor(() => expect(gifFrames.byteLength).toBe(0));
    expect(gif.frames.some(Boolean)).toBe(false);
  });

  it("frees a GIF that is replaced", async () => {
    configureGifWorkerUrl(undefined);
    await setup();
    const gif = await gifFrames.open(createFile());
    setGif(gif);
    API.setElements([createElement()]);
    await act(() => vi.waitFor(() => expect(gif.frames[1]).toBeDefined()));
    h.app.imageCache.delete(GIF);
    API.setAppState({ scrollX: 1 });
    await vi.waitFor(() => expect(gifFrames.byteLength).toBe(0));
  });

  it("exports the frame that the GIF stands on, and keeps none", async () => {
    configureGifWorkerUrl(undefined);
    mockMultipleHTMLImageElements([[37, 20]]);
    const drawn: number[] = [];
    const { drawImage } = CanvasRenderingContext2D.prototype;
    vi.spyOn(
      CanvasRenderingContext2D.prototype,
      "drawImage",
    ).mockImplementation(function (this: any, ...args: any[]) {
      drawn.push(args[0].width);
      return (drawImage as any).apply(this, args);
    });
    const load = vi.spyOn(gifFrames, "load");
    await exportToCanvas({
      elements: [
        createElement({ playing: false, frameIndex: 2 }),
        createElement({ frameIndex: 1 }, { id: "second" }),
      ] as any,
      files: {
        [GIF]: {
          id: GIF,
          mimeType: MIME_TYPES.gif,
          blob: createFile(),
          created: 1,
        } as any,
      },
      appState: {},
    } as any);
    expect(load.mock.calls[0][1]).toEqual([
      expect.objectContaining({ shown: [2, 1], isExport: true }),
    ]);
    // the size of the file, see below
    expect(drawn.filter((width) => width === 37)).toHaveLength(2);
    expect(gifFrames.byteLength).toBe(0);
  });
});

function createFile() {
  return new Blob(
    [
      encodeGif({
        width: 37,
        height: 20,
        palette: [0, 0, 0, 255, 0, 0, 0, 255, 0, 0, 0, 255],
        frames: [0, 1, 2].map((color) => ({
          width: 37,
          height: 20,
          colors: new Uint8Array(37 * 20).fill(color),
        })),
      }),
    ],
    { type: MIME_TYPES.gif },
  );
}
