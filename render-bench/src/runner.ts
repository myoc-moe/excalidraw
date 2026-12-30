import { flushSync } from "react-dom";

import {
  applyDarkModeFilter,
  sceneCoordsToViewportCoords,
} from "@excalidraw/common";
import { getElementBounds, newElementWith } from "@excalidraw/element";

import type { Radians } from "@excalidraw/math";

import {
  getApp,
  getDraws,
  getLook,
  getMemory,
  getWaiting,
  hasBlurryImage,
  watchDraws,
  type Memory,
} from "./probe";

import { runFeel, type Feel } from "./feel";

import type { Board } from "./board";

const nextFrame = () =>
  new Promise<number>((resolve) => requestAnimationFrame(resolve));

export const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

export type Motion = {
  frames: number;
  fps: number;
  /** of the slowest 1% of the frames */
  fpsLow: number;
  longest: number;
  /** ms of the main thread for each frame, all of the editor */
  work: number;
  workHigh: number;
  draws: number;
  /** share of the frames with an image that was missing or blurry */
  waiting: number;
  memory: Memory;
};

export type Rest = {
  seconds: number;
  draws: number;
  /** ms of the main thread for each second, in frames the page asks for */
  longest: number;
};

export type Shot = {
  name: string;
  blob: Blob;
  width: number;
  height: number;
  /** boxes of the images in the shot, in its px */
  images: { id: string; box: [number, number, number, number] }[];
};

export type RendererResult = {
  label: string;
  /** the renderer that really ran: a backend can give up */
  ran: string;
  firstPicture: number;
  /** ms until nothing on screen is blurry or missing any more */
  looksSharp: number;
  /** ms until all work ends, also that for images outside the view */
  sharp: number;
  steps: Record<string, Motion>;
  feel: Record<string, Feel>;
  rest: Rest;
  restGif: Rest;
  peak: Memory;
  end: Memory;
  extra: Record<string, number | string>;
  shots: Shot[];
  errors: string[];
};

const median = (values: number[]) =>
  [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

const highest = (values: number[], share: number) => {
  const top = [...values]
    .sort((a, b) => b - a)
    .slice(0, Math.max(1, Math.floor(values.length * share)));
  return top.reduce((sum, value) => sum + value, 0) / top.length;
};

let peak: Memory;
const sampleMemory = () => {
  const memory = getMemory();
  if (!peak || memory.pictures > peak.pictures) {
    peak = memory;
  }
  return memory;
};

/** ms until the last draw, once nothing was drawn for a moment and nothing is
 * still loading */
const waitUntilQuiet = async (start: number, max = 30_000) => {
  let last = performance.now();
  let draws = getDraws();
  while (performance.now() - start < max) {
    await sleep(30);
    sampleMemory();
    const now = getDraws();
    const { missing, pending } = getWaiting();
    if (now !== draws || missing || pending) {
      draws = now;
      last = performance.now();
    } else if (performance.now() - last > 700) {
      return last - start;
    }
  }
  return max;
};

type View = {
  zoom: number;
  x: number;
  y: number;
  /** of the view, in radians. Not set: it stays. */
  rotation?: number;
};

/** `x`, `y` in the scene is the middle of the view */
const toScroll = ({ zoom, x, y }: View) => {
  const { width, height } = getApp().state;
  return {
    zoom: { value: zoom as any },
    scrollX: width / 2 / zoom - x,
    scrollY: height / 2 / zoom - y,
  };
};

const setView = (view: View) =>
  flushSync(() => getApp().setState(toScroll(view)));

/** Moves the view along a path for some time, as the wheel does it. A slow
 * renderer shows fewer steps of the same path. */
const move = async (
  board: Board,
  seconds: number,
  path: (progress: number) => View,
  kind: "pan" | "zoom" | "rotate",
): Promise<Motion> => {
  const app = getApp();
  setView(path(0));
  await waitUntilQuiet(performance.now(), 20_000);
  const deltas: number[] = [];
  const works: number[] = [];
  const channel = new MessageChannel();
  let frameStart = 0;
  channel.port1.onmessage = () => works.push(performance.now() - frameStart);
  const startDraws = getDraws();
  let waiting = 0;
  const start = await nextFrame();
  let last = start;
  while (true) {
    const time = await nextFrame();
    deltas.push(time - last);
    last = time;
    const progress = (time - start) / (seconds * 1000);
    if (progress >= 1) {
      break;
    }
    frameStart = performance.now();
    // after the frame is made
    channel.port2.postMessage(0);
    flushSync(() => {
      const view = path(progress);
      const scroll = toScroll(view);
      if (kind === "rotate") {
        // as `AppRotate.setRotation` does it for each step of the gesture
        app.viewport.translate(() => ({
          ...scroll,
          viewpointRotation: (view.rotation ?? 0) as Radians,
        }));
      } else if (kind === "zoom") {
        app.viewport.translate(
          () => ({ ...scroll, shouldCacheIgnoreZoom: true }),
          { zoomPreConstrained: true },
        );
        app.resetShouldCacheIgnoreZoomDebounced({
          x: app.state.width / 2,
          y: app.state.height / 2,
        });
      } else {
        app.viewport.translate(() => scroll, { isPanStep: true });
      }
    });
    waiting += hasBlurryImage(board) ? 1 : 0;
    if (deltas.length % 15 === 0) {
      sampleMemory();
    }
  }
  channel.port1.close();
  return {
    frames: deltas.length,
    fps: 1000 / median(deltas),
    fpsLow: 1000 / highest(deltas, 0.01),
    longest: Math.max(...deltas),
    work: median(works),
    workHigh: highest(works, 0.01),
    draws: getDraws() - startDraws,
    waiting: waiting / deltas.length,
    memory: sampleMemory(),
  };
};

const rest = async (seconds: number): Promise<Rest> => {
  const draws = getDraws();
  let longest = 0;
  let last = await nextFrame();
  const end = last + seconds * 1000;
  while (last < end) {
    const time = await nextFrame();
    longest = Math.max(longest, time - last);
    last = time;
  }
  return { seconds, draws: getDraws() - draws, longest };
};

const setGifs = (playing: boolean) => {
  const app = getApp();
  flushSync(() =>
    app.updateScene({
      elements: app.scene.getElementsIncludingDeleted().map((element) =>
        element.type === "image" && element.gifPlayback
          ? newElementWith(element, {
              gifPlayback: { ...element.gifPlayback, frameIndex: 0, playing },
            })
          : element,
      ),
    }),
  );
};

/** the scene on the color of the board, as the user sees it */
const shoot = async (name: string, view: View): Promise<Shot> => {
  const app = getApp();
  setView(view);
  await waitUntilQuiet(performance.now(), 20_000);
  const { backend } = app.canvasLayers;
  const source = backend?.canvas ?? app.canvas;
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(app.state.width * devicePixelRatio);
  canvas.height = Math.round(app.state.height * devicePixelRatio);
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.fillStyle = applyDarkModeFilter(
    app.state.viewBackgroundColor,
    app.state.theme === "dark",
  );
  context.fillRect(0, 0, canvas.width, canvas.height);
  backend?.flush();
  context.drawImage(source, 0, 0);
  const images: Shot["images"] = [];
  const elementsMap = app.scene.getNonDeletedElementsMap();
  for (const element of app.scene.getNonDeletedElements()) {
    if (element.type !== "image") {
      continue;
    }
    const [x1, y1, x2, y2] = getElementBounds(element, elementsMap);
    const corners = [
      [x1, y1],
      [x2, y1],
      [x2, y2],
      [x1, y2],
    ].map(([sceneX, sceneY]) =>
      sceneCoordsToViewportCoords(
        { sceneX, sceneY },
        { ...app.state, offsetLeft: 0, offsetTop: 0 },
      ),
    );
    const xs = corners.map(({ x }) => x * devicePixelRatio);
    const ys = corners.map(({ y }) => y * devicePixelRatio);
    const box: [number, number, number, number] = [
      Math.max(0, Math.floor(Math.min(...xs))),
      Math.max(0, Math.floor(Math.min(...ys))),
      Math.min(canvas.width, Math.ceil(Math.max(...xs))),
      Math.min(canvas.height, Math.ceil(Math.max(...ys))),
    ];
    if (box[2] - box[0] > 4 && box[3] - box[1] > 4) {
      images.push({ id: element.id, box });
    }
  }
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("shot")))),
  );
  const { width, height } = canvas;
  canvas.width = 0;
  return { name, blob, width, height, images };
};

/** the path of a pan: loops over the board, at about 900 px of the screen each
 * second */
const createPan = (board: Board, zoom: number, seconds: number) => {
  const { width, height } = getApp().state;
  const speed = 900 / zoom;
  const radiusX = Math.max(
    50,
    Math.min(board.width / 2 - width / 2 / zoom, 6000),
  );
  const radiusY = Math.max(
    50,
    Math.min(board.height / 2 - height / 2 / zoom, 4500),
  );
  const turn = (speed * seconds) / Math.max(radiusX, radiusY);
  return (progress: number): View => ({
    zoom,
    x: board.width / 2 + Math.sin(progress * turn) * radiusX,
    y: board.height / 2 + Math.sin(progress * turn * 0.73 + 0.5) * radiusY,
  });
};

/** As the app does it: the thumbnails first, then the files. */
export const openBoard = async (board: Board) => {
  const app = getApp();
  for (const id of board.spoilerIds) {
    app.spoilers.markFile(id as any, true);
  }
  app.updateScene({ elements: board.elements });
  await Promise.all(
    board.thumbnails.map(({ id, file }) =>
      app.addImagePlaceholder(id as any, file),
    ),
  );
  app.addFiles(board.files);
};

export const runRenderer = async ({
  board,
  label,
  mount,
  unmount,
  speed,
  onStep,
  isWarmUp,
}: {
  board: Board;
  label: string;
  /** resolves when the editor is there */
  mount: () => Promise<void>;
  unmount: () => void;
  /** 1 for the real test. More makes each part shorter. */
  speed: number;
  onStep: (step: string) => void;
  /** only opens the board, and measures nothing */
  isWarmUp?: boolean;
}): Promise<RendererResult> => {
  const errors: string[] = [];
  const onError = (event: ErrorEvent) => errors.push(event.message);
  window.addEventListener("error", onError);
  peak = undefined as any;
  try {
    onStep("open");
    await mount();
    const app = getApp();
    watchDraws();
    const middle = { x: board.width / 2, y: board.height / 2 };
    setView({ zoom: 0.25, ...middle });
    await sleep(300);

    const start = performance.now();
    const opened = openBoard(board);
    let firstPicture = -1;
    const watchFirst = async () => {
      while (firstPicture < 0 && performance.now() - start < 60_000) {
        await nextFrame();
        const visible = app.visibleElements.filter(
          (element) => element.type === "image" && !element.gifPlayback,
        );
        const isLoaded =
          visible.length > 0 &&
          (app.canvasLayers.backend
            ? getDraws() > 0 && !getWaiting().missing
            : visible.every((element) => {
                const image = app.imageCache.get((element as any).fileId);
                return image && !(image.image instanceof Promise);
              }));
        if (isLoaded) {
          await nextFrame();
          firstPicture = performance.now() - start;
        }
      }
    };
    void watchFirst();
    let looksSharp = -1;
    let isOpening = true;
    const watchLook = async () => {
      while (isOpening) {
        await nextFrame();
        if (!isOpening) {
          return;
        }
        const look = getLook(board);
        const isSharp =
          app.visibleElements.length > 0 && !look.blurry && !look.missing;
        looksSharp = !isSharp
          ? -1
          : looksSharp < 0
          ? performance.now() - start
          : looksSharp;
      }
    };
    void watchLook();
    await opened;
    await sleep(500);
    const sharp = await waitUntilQuiet(start, 60_000);
    isOpening = false;
    if (isWarmUp) {
      return undefined as any;
    }
    sampleMemory();

    const steps: Record<string, Motion> = {};
    const seconds = 10 / speed;
    if (new URLSearchParams(location.search).get("part") === "feel") {
      onStep("wheel and trackpad");
      const feel = await runFeel(board, async (view) => {
        setView(view);
        await waitUntilQuiet(performance.now(), 20_000);
        await sleep(
          1000 * Number(new URLSearchParams(location.search).get("pause")),
        );
      });
      const none = { seconds: 0, draws: 0, longest: 0 };
      const { backend } = app.canvasLayers;
      return {
        label,
        ran: backend ? "new" : "Canvas 2D",
        firstPicture,
        looksSharp,
        sharp,
        steps,
        feel,
        rest: none,
        restGif: none,
        peak,
        end: sampleMemory(),
        extra: { ...backend?.getStats().extra },
        shots: [],
        errors,
      };
    }
    onStep("pan at 25%");
    steps["Pan at 25%"] = await move(
      board,
      seconds,
      createPan(board, 0.25, seconds),
      "pan",
    );
    onStep("pan at 100%");
    steps["Pan at 100%"] = await move(
      board,
      seconds,
      createPan(board, 1, seconds),
      "pan",
    );
    // all images in the view, on a path that stays near the middle
    const all = Math.max(
      0.05,
      Math.min(app.state.width / board.width, app.state.height / board.height),
    );
    onStep("pan with all images in view");
    steps["Pan, all images in view"] = await move(
      board,
      seconds,
      (progress) => ({
        zoom: all,
        x: middle.x + (Math.sin(progress * 20) * 60) / all,
        y: middle.y + (Math.sin(progress * 14) * 40) / all,
      }),
      "pan",
    );
    onStep("zoom 5% to 200% and back");
    steps["Zoom 5% to 200% and back"] = await move(
      board,
      seconds,
      (progress) => {
        const there = 1 - Math.abs(progress * 2 - 1);
        return { zoom: 0.05 * 40 ** there, ...board.detail };
      },
      "zoom",
    );
    for (const zoom of [0.25, 1]) {
      const name = `Turn the view at ${zoom * 100}%`;
      onStep(name.toLowerCase());
      // one full turn, there and back, so that the last step is upright
      steps[name] = await move(
        board,
        seconds,
        (progress) => ({
          zoom,
          ...board.detail,
          rotation: Math.sin(progress * Math.PI * 2) * Math.PI,
        }),
        "rotate",
      );
      flushSync(() => app.setState({ viewpointRotation: 0 as Radians }));
    }

    onStep("wheel and trackpad");
    const feel = await runFeel(board, async (view) => {
      setView(view);
      await waitUntilQuiet(performance.now(), 20_000);
    });

    onStep("rest");
    const gif = board.elements.find((element) => element.id.startsWith("gif"))!;
    setView({ zoom: 1, x: gif.x + 100, y: gif.y + 75 });
    await waitUntilQuiet(performance.now());
    const restStill = await rest(10 / speed);
    setGifs(true);
    await sleep(500);
    const restGif = await rest(10 / speed);
    setGifs(false);
    const end = sampleMemory();

    onStep("pictures to compare");
    const shots: Shot[] = [];
    shots.push(
      await shoot("Whole board", {
        zoom: Math.max(
          0.05,
          Math.min(
            app.state.width / board.width,
            app.state.height / board.height,
          ),
        ),
        ...middle,
      }),
      await shoot("25%", { zoom: 0.25, ...board.detail }),
      await shoot("100%", { zoom: 1, ...board.detail }),
      await shoot("200%", {
        zoom: 2,
        x: board.detail.x + 100,
        y: board.detail.y,
      }),
    );
    flushSync(() => app.setState({ viewpointRotation: 0.4 as Radians }));
    shots.push(await shoot("Turned view, 50%", { zoom: 0.5, ...board.detail }));
    flushSync(() =>
      app.setState({ viewpointRotation: (Math.PI / 2) as Radians }),
    );
    shots.push(
      await shoot("Turned by 90 degrees, 100%", { zoom: 1, ...board.detail }),
    );
    flushSync(() =>
      app.setState({ viewpointRotation: 0 as Radians, theme: "dark" }),
    );
    shots.push(await shoot("Dark, 50%", { zoom: 0.5, ...board.detail }));

    const { backend } = app.canvasLayers;
    return {
      label,
      ran: backend ? "new" : "Canvas 2D",
      firstPicture,
      looksSharp,
      sharp,
      steps,
      feel,
      rest: restStill,
      restGif,
      peak,
      end,
      extra: {
        ...backend?.getStats().extra,
        "GIFs unpacked": [...app.imageCache.values()].filter(
          ({ gif }) => gif?.frames.length,
        ).length,
      },
      shots,
      errors,
    };
  } finally {
    window.removeEventListener("error", onError);
    unmount();
    // time to give the memory back
    await sleep(1500);
  }
};

export type Difference = {
  name: string;
  /** share of the pixels that differ by more than 16 of 255 in a color, and by
   * more than 64 */
  small: number;
  large: number;
  /** images with more than a third of their pixels far off; a tiny image must
   * also be off in the mean color of its parts (see `hasOtherParts`) */
  wrongImages: string[];
  images: number;
  /** old, new, and the difference, for the page */
  pictures: [string, string, string];
};

const readShot = async (shot: Shot) => {
  const url = URL.createObjectURL(shot.blob);
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = shot.width;
  canvas.height = shot.height;
  const context = canvas.getContext("2d", { willReadFrequently: true })!;
  context.drawImage(image, 0, 0);
  const data = context.getImageData(0, 0, shot.width, shot.height);
  canvas.width = 0;
  return { url, data };
};

/** Smaller than this (in pixels), an image is only a few samples of its picture:
 * Canvas 2D takes other samples than a smooth reduction does, so single pixels
 * are far off although the picture is the same. */
const TINY_IMAGE = 48;

/** Whether more than a quarter of the 4x4 parts of a box have another mean
 * color: another picture, or none. */
const hasOtherParts = (
  a: ImageData,
  b: ImageData,
  [x1, y1, x2, y2]: readonly [number, number, number, number],
) => {
  const PARTS = 4;
  const sums = new Float64Array(PARTS * PARTS * 3);
  const counts = new Float64Array(PARTS * PARTS);
  for (let y = y1; y < y2; y++) {
    for (let x = x1; x < x2; x++) {
      const part =
        Math.floor(((y - y1) * PARTS) / (y2 - y1)) * PARTS +
        Math.floor(((x - x1) * PARTS) / (x2 - x1));
      const p = (y * a.width + x) * 4;
      counts[part]++;
      for (let color = 0; color < 3; color++) {
        sums[part * 3 + color] += a.data[p + color] - b.data[p + color];
      }
    }
  }
  let other = 0;
  let filled = 0;
  counts.forEach((count, part) => {
    if (count) {
      filled++;
      const isOther = [0, 1, 2].some(
        (color) => Math.abs(sums[part * 3 + color]) / count > 40,
      );
      other += isOther ? 1 : 0;
    }
  });
  return other > filled / 4;
};

export const compareShots = async (
  oldShots: Shot[],
  newShots: Shot[],
): Promise<Difference[]> => {
  const differences: Difference[] = [];
  for (const [index, shot] of oldShots.entries()) {
    const other = newShots[index];
    if (!other || other.width !== shot.width || other.height !== shot.height) {
      continue;
    }
    const a = await readShot(shot);
    const b = await readShot(other);
    const { width, height } = shot;
    const isFar = new Uint8Array(width * height);
    const map = new ImageData(width, height);
    let small = 0;
    let large = 0;
    for (let i = 0; i < width * height; i++) {
      const p = i * 4;
      const distance = Math.max(
        Math.abs(a.data.data[p] - b.data.data[p]),
        Math.abs(a.data.data[p + 1] - b.data.data[p + 1]),
        Math.abs(a.data.data[p + 2] - b.data.data[p + 2]),
      );
      small += distance > 16 ? 1 : 0;
      large += distance > 64 ? 1 : 0;
      isFar[i] = distance > 64 ? 1 : 0;
      map.data.set(
        distance > 64
          ? [220, 0, 30, 255]
          : distance > 16
          ? [255, 170, 60, 255]
          : [240, 240, 240, 255],
        p,
      );
    }
    const wrongImages = shot.images
      .filter(({ box }) => {
        const [x1, y1, x2, y2] = box;
        let far = 0;
        for (let y = y1; y < y2; y++) {
          for (let x = x1; x < x2; x++) {
            far += isFar[y * width + x];
          }
        }
        return (
          far > ((x2 - x1) * (y2 - y1)) / 3 &&
          (Math.min(x2 - x1, y2 - y1) >= TINY_IMAGE ||
            hasOtherParts(a.data, b.data, box))
        );
      })
      .map(({ id }) => id);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d")!.putImageData(map, 0, 0);
    const mapBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve),
    );
    canvas.width = 0;
    differences.push({
      name: shot.name,
      small: small / (width * height),
      large: large / (width * height),
      wrongImages,
      images: shot.images.length,
      pictures: [a.url, b.url, mapBlob ? URL.createObjectURL(mapBlob) : ""],
    });
  }
  return differences;
};

/** One result from several rounds of the same renderer: the mean, but of the
 * longest frames the longest one. */
export const mergeRounds = (rounds: RendererResult[]): RendererResult => {
  const merge = (values: any[], key: string): any => {
    const [first] = values;
    if (typeof first === "number") {
      if (
        ["sharpAfter", "looksSharp"].includes(key) &&
        values.some((value) => value < 0)
      ) {
        // never in one of them
        return -1;
      }
      return key === "longest" || key === "jump"
        ? Math.max(...values)
        : values.reduce((sum, value) => sum + value, 0) / values.length;
    }
    if (first && typeof first === "object" && !Array.isArray(first)) {
      return Object.fromEntries(
        Object.keys(first).map((name) => [
          name,
          merge(
            values.map((value) => value[name]),
            name,
          ),
        ]),
      );
    }
    return first;
  };
  const last = rounds[rounds.length - 1];
  return {
    ...(merge(
      rounds.map(({ shots, errors, extra, ...rest }) => rest),
      "",
    ) as RendererResult),
    shots: last.shots,
    extra: last.extra,
    errors: rounds.flatMap(({ errors }) => errors),
  };
};
