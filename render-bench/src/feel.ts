import { sceneCoordsToViewportCoords } from "@excalidraw/common";

import { getApp, getLook, getWaiting } from "./probe";

import type { Board } from "./board";

/**
 * What a user sees and feels during a gesture. The events are those of a mouse
 * wheel and a trackpad, and go through the code of the editor that handles them.
 */
export type Feel = {
  /** mean share of the elements on screen, by area, over all frames */
  blurry: number;
  missing: number;
  /** ms from the last event until all is sharp */
  sharpAfter: number;
  /** the largest change of the zoom from one frame to the next, as a factor */
  jump: number;
  /** Frames that go by until an event shows, mean. 0: it is in the frame that the
   * browser is about to show when the event comes. */
  latency: number;
  longest: number;
};

const nextFrame = () =>
  new Promise<number>((resolve) => requestAnimationFrame(resolve));

const getView = () => {
  const { scrollX, scrollY, zoom } = getApp().state;
  return `${scrollX},${scrollY},${zoom.value}`;
};

type Step = { at: number; deltaX?: number; deltaY?: number };

const play = async (
  board: Board,
  steps: Step[],
  pointer: { x: number; y: number },
): Promise<Feel> => {
  const app = getApp();
  const target = app.interactiveCanvas!;
  const { offsetLeft, offsetTop } = app.state;
  const position = {
    clientX: pointer.x + offsetLeft,
    clientY: pointer.y + offsetTop,
  };
  target.dispatchEvent(
    new PointerEvent("pointermove", { ...position, bubbles: true }),
  );
  // the hand rests before it turns the wheel
  await new Promise((resolve) => setTimeout(resolve, 400));

  const looks: { blurry: number; missing: number }[] = [];
  const latencies: number[] = [];
  let jump = 1;
  let longest = 0;
  let sharpAt = -1;
  let zoom = app.state.zoom.value;
  const start = await nextFrame();
  let last = start;
  let next = 0;
  const end = steps[steps.length - 1].at;
  while (true) {
    const time = await nextFrame();
    longest = Math.max(longest, time - last);
    last = time;
    const elapsed = time - start;
    let isMoving = false;
    while (next < steps.length && steps[next].at <= elapsed) {
      const { deltaX = 0, deltaY = 0 } = steps[next];
      const before = getView();
      // Not the second event of a slow frame, and not one that only changes where
      // a zoom goes that is on its way.
      const isMeasured: boolean =
        !isMoving && !(app.wheel as unknown as { glide: unknown }).glide;
      target.dispatchEvent(
        new WheelEvent("wheel", {
          ...position,
          deltaX,
          deltaY,
          ctrlKey: deltaY !== 0,
          bubbles: true,
          cancelable: true,
        }),
      );
      next++;
      isMoving = true;
      // the update has to be there before the browser shows the frame
      if (!isMeasured) {
        continue;
      }
      if (getView() !== before) {
        latencies.push(0);
      } else {
        void (async () => {
          for (let late = 1; late < 6; late++) {
            await nextFrame();
            if (getView() !== before) {
              latencies.push(late);
              return;
            }
          }
        })();
      }
    }
    const { zoom: now } = app.state;
    jump = Math.max(jump, now.value / zoom, zoom / now.value);
    isMoving ||= zoom !== now.value;
    zoom = now.value;
    const look = getLook(board);
    if (elapsed <= end + 300) {
      looks.push(look);
    }
    if (elapsed > end) {
      const { missing, pending } = getWaiting();
      const isSharp =
        !isMoving &&
        !look.blurry &&
        !look.missing &&
        !missing &&
        !pending &&
        !app.state.shouldCacheIgnoreZoom;
      if (!isSharp) {
        sharpAt = -1;
      } else if (sharpAt < 0) {
        sharpAt = elapsed - end;
      }
      if (sharpAt >= 0 && elapsed - end - sharpAt > 400) {
        break;
      }
      if (elapsed - end > 10_000) {
        sharpAt = -1;
        break;
      }
    }
  }
  const mean = (key: "blurry" | "missing") =>
    looks.reduce((sum, look) => sum + look[key], 0) / looks.length;
  return {
    blurry: mean("blurry"),
    missing: mean("missing"),
    sharpAfter: sharpAt,
    jump,
    latency:
      latencies.reduce((sum, value) => sum + value, 0) /
      Math.max(1, latencies.length),
    longest,
  };
};

const zoomSteps = (count: number, gap: number, delta: number): Step[] =>
  Array.from({ length: count }, (_, index) => ({
    at: index * gap,
    deltaY: delta,
  }));

/** `prepare` puts the view at a zoom and waits until all is quiet. */
export const runFeel = async (
  board: Board,
  prepare: (view: { zoom: number; x: number; y: number }) => Promise<void>,
): Promise<Record<string, Feel>> => {
  const app = getApp();
  const image = board.elements.filter(
    ({ type, id }) => type === "image" && !id.startsWith("gif"),
  );
  const { x, y, width, height } = image[Math.floor(image.length * 0.55)];
  const at = { x: x + width / 2, y: y + height / 2 };
  const toPointer = () => {
    const point = sceneCoordsToViewportCoords(
      { sceneX: at.x, sceneY: at.y },
      { ...app.state, offsetLeft: 0, offsetTop: 0 },
    );
    return { x: point.x, y: point.y };
  };
  const feels: Record<string, Feel> = {};

  // from the whole board into a photo, and back
  await prepare({ zoom: 0.1, x: at.x + 900, y: at.y + 500 });
  feels["Wheel into a photo"] = await play(
    board,
    zoomSteps(14, 55, -100),
    toPointer(),
  );
  feels["Wheel back out"] = await play(
    board,
    zoomSteps(14, 55, 100),
    toPointer(),
  );

  // a throw with the trackpad, over a part that was not in the view yet
  await prepare({ zoom: 0.5, x: board.width * 0.15, y: board.height * 0.3 });
  feels["Throw to the side"] = await play(
    board,
    Array.from({ length: 70 }, (_, index) => ({
      at: index * 16,
      deltaX: 160 * 0.965 ** index,
    })),
    { x: app.state.width / 2, y: app.state.height / 2 },
  );
  return feels;
};
