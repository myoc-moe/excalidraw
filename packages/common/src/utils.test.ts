import {
  getNearestScrollableContainer,
  isInputLike,
  isInteractive,
  isToolIcon,
  isTransparent,
  isWritableElement,
  mapFind,
  reduceToCommonValue,
} from "@excalidraw/common";
import { vi } from "vitest";

import type { Radians } from "@excalidraw/math";

// Import directly to avoid the @excalidraw/common throttleRAF mock from setupTests.ts.
import {
  applyViewOrientation,
  getSceneBoxVisualTopLeft,
  getViewOrientationCSS,
  normalizeViewRotation,
  sceneBoundsToViewportBox,
  sceneCoordsToViewportCoords,
  sceneToViewDirection,
  sceneVectorToViewportVector,
  throttleRAF,
  undoViewOrientation,
  viewportBoxToSceneBounds,
  viewportCoordsToSceneCoords,
  viewportPointToUprightPoint,
  viewportVectorToSceneVector,
  viewToSceneDirection,
} from "./utils";

type RafCallback = FrameRequestCallback;

describe("@excalidraw/common/utils", () => {
  describe("MyOC regression: viewpoint coordinate transforms", () => {
    const baseState = {
      zoom: { value: 2 as any },
      offsetLeft: 30,
      offsetTop: 40,
      scrollX: 11,
      scrollY: -7,
      width: 800,
      height: 600,
      viewpointRotation: 0 as Radians,
    };

    it.each([
      { horizontal: false, vertical: false },
      { horizontal: true, vertical: false },
      { horizontal: false, vertical: true },
      { horizontal: true, vertical: true },
    ])(
      "round-trips scene coordinates for $horizontal/$vertical",
      (viewpointFlip) => {
        const state = { ...baseState, viewpointFlip };
        const viewport = sceneCoordsToViewportCoords(
          { sceneX: 125, sceneY: 80 },
          state,
        );

        expect(
          viewportCoordsToSceneCoords(
            { clientX: viewport.x, clientY: viewport.y },
            state,
          ),
        ).toEqual({ x: 125, y: 80 });
      },
    );
  });

  describe("MyOC regression: view transform helpers", () => {
    const views = [
      { horizontal: false, vertical: false },
      { horizontal: true, vertical: false },
      { horizontal: false, vertical: true },
      { horizontal: true, vertical: true },
    ].flatMap((viewpointFlip) =>
      [0.5, 1, 2].map((zoom) => ({
        viewpointFlip,
        signX: viewpointFlip.horizontal ? -1 : 1,
        signY: viewpointFlip.vertical ? -1 : 1,
        zoom: { value: zoom as any },
        offsetLeft: 30,
        offsetTop: 40,
        scrollX: 11,
        scrollY: -7,
        width: 800,
        height: 600,
        viewpointRotation: 0 as Radians,
      })),
    );

    it("ignores the flip of an axis whose size is not known", () => {
      const point = { x: 100, y: 50 };
      const viewpointFlip = { horizontal: true, vertical: true };

      const viewpointRotation = 0 as Radians;

      expect(
        viewportPointToUprightPoint(point, {
          viewpointFlip,
          viewpointRotation,
        }),
      ).toEqual(point);
      expect(
        viewportPointToUprightPoint(point, {
          viewpointFlip,
          viewpointRotation,
          width: 800,
        }),
      ).toEqual({ x: 700, y: 50 });
    });

    describe.each(views)("$viewpointFlip at zoom $zoom.value", (view) => {
      const { signX, signY, zoom } = view;

      it("turns vectors to the screen and back", () => {
        const vector = { x: 12, y: -8 };

        expect(sceneToViewDirection(vector, view)).toEqual({
          x: 12 * signX,
          y: -8 * signY,
        });
        expect(sceneVectorToViewportVector(vector, view)).toEqual({
          x: 12 * signX * zoom.value,
          y: -8 * signY * zoom.value,
        });
        expect(
          viewToSceneDirection(sceneToViewDirection(vector, view), view),
        ).toEqual(vector);
        expect(
          viewportVectorToSceneVector(
            sceneVectorToViewportVector(vector, view),
            view,
          ),
        ).toEqual(vector);
      });

      it("agrees with the coordinate pair on vectors", () => {
        const from = sceneCoordsToViewportCoords(
          { sceneX: 100, sceneY: 50 },
          view,
        );
        const to = sceneCoordsToViewportCoords(
          { sceneX: 112, sceneY: 42 },
          view,
        );

        expect(sceneVectorToViewportVector({ x: 12, y: -8 }, view)).toEqual({
          x: to.x - from.x,
          y: to.y - from.y,
        });
      });

      it("moves the content by a screen vector through the scroll", () => {
        const point = { sceneX: 100, sceneY: 50 };
        const before = sceneCoordsToViewportCoords(point, view);
        const scroll = viewportVectorToSceneVector({ x: 40, y: -24 }, view);
        const after = sceneCoordsToViewportCoords(point, {
          ...view,
          scrollX: view.scrollX + scroll.x,
          scrollY: view.scrollY + scroll.y,
        });

        expect(after).toEqual({ x: before.x + 40, y: before.y - 24 });
      });

      it("undoes the flip of a point about the view centre", () => {
        expect(viewportPointToUprightPoint({ x: 400, y: 300 }, view)).toEqual({
          x: 400,
          y: 300,
        });
        expect(viewportPointToUprightPoint({ x: 100, y: 50 }, view)).toEqual({
          x: 400 - 300 * signX,
          y: 300 - 250 * signY,
        });
      });

      it("maps a screen box to its scene bounds", () => {
        const [minX, minY, maxX, maxY] = viewportBoxToSceneBounds(
          { left: 130, top: 90, right: 330, bottom: 390 },
          view,
        );
        const topLeft = getSceneBoxVisualTopLeft(
          { x: minX, y: minY, width: maxX - minX, height: maxY - minY },
          view,
        );

        expect(maxX - minX).toBe(200 / zoom.value);
        expect(maxY - minY).toBe(300 / zoom.value);
        expect(
          sceneCoordsToViewportCoords(
            { sceneX: topLeft.x, sceneY: topLeft.y },
            view,
          ),
        ).toEqual({ x: 130, y: 90 });
      });

      it("has the same scene bounds for the full view as an upright view", () => {
        const fullView = { left: 30, top: 40, right: 830, bottom: 640 };

        expect(viewportBoxToSceneBounds(fullView, view)).toEqual(
          viewportBoxToSceneBounds(fullView, {
            ...view,
            viewpointFlip: undefined,
          }),
        );
      });

      it("turns a canvas and a CSS box like a vector, and can cancel it", () => {
        const scale = [1, 1];
        const context = {
          scale: (x: number, y: number) => {
            scale[0] *= x;
            scale[1] *= y;
          },
        } as CanvasRenderingContext2D;

        applyViewOrientation(context, view);
        expect(scale).toEqual([signX, signY]);
        expect(getViewOrientationCSS(view)).toBe(
          signX === 1 && signY === 1 ? "" : `scale(${signX}, ${signY})`,
        );

        undoViewOrientation(context, view);
        expect(scale).toEqual([1, 1]);
      });
    });
  });

  describe("MyOC regression: view transform helpers in a turned view", () => {
    const views = [0, 30, 90, 180, -135].flatMap((degrees) =>
      [
        { horizontal: false, vertical: false },
        { horizontal: true, vertical: false },
        { horizontal: false, vertical: true },
        { horizontal: true, vertical: true },
      ].flatMap((viewpointFlip) =>
        [0.5, 1, 2].map((zoom) => ({
          degrees,
          viewpointFlip,
          viewpointRotation: ((degrees * Math.PI) / 180) as Radians,
          zoom: { value: zoom as any },
          offsetLeft: 30,
          offsetTop: 40,
          scrollX: 11,
          scrollY: -7,
          width: 800,
          height: 600,
        })),
      ),
    );
    const expectVector = (
      actual: { x: number; y: number },
      expected: { x: number; y: number },
    ) => {
      expect(actual.x).toBeCloseTo(expected.x, 8);
      expect(actual.y).toBeCloseTo(expected.y, 8);
    };

    describe.each(views)(
      "$degrees degrees, $viewpointFlip, zoom $zoom.value",
      (view) => {
        const { viewpointFlip, viewpointRotation, zoom } = view;
        /** `R(rotation) x F(flip) x vector`, written out */
        const orient = (x: number, y: number) => {
          const fx = viewpointFlip.horizontal ? -x : x;
          const fy = viewpointFlip.vertical ? -y : y;
          const cos = Math.cos(viewpointRotation);
          const sin = Math.sin(viewpointRotation);
          return { x: fx * cos - fy * sin, y: fx * sin + fy * cos };
        };

        it("shows a scene point where the contract puts it, and goes back", () => {
          // the scene point at the centre of the view
          const c = {
            x: 400 / zoom.value - view.scrollX,
            y: 300 / zoom.value - view.scrollY,
          };
          const turned = orient(125 - c.x, 80 - c.y);
          const viewport = sceneCoordsToViewportCoords(
            { sceneX: 125, sceneY: 80 },
            view,
          );

          expectVector(viewport, {
            x: 30 + 400 + zoom.value * turned.x,
            y: 40 + 300 + zoom.value * turned.y,
          });
          expectVector(
            viewportCoordsToSceneCoords(
              { clientX: viewport.x, clientY: viewport.y },
              view,
            ),
            { x: 125, y: 80 },
          );
        });

        it("turns vectors to the screen and back", () => {
          const vector = { x: 12, y: -8 };
          const turned = orient(12, -8);

          expectVector(sceneToViewDirection(vector, view), turned);
          expectVector(sceneVectorToViewportVector(vector, view), {
            x: turned.x * zoom.value,
            y: turned.y * zoom.value,
          });
          expectVector(viewToSceneDirection(turned, view), vector);
          expectVector(
            viewportVectorToSceneVector(
              sceneVectorToViewportVector(vector, view),
              view,
            ),
            vector,
          );
        });

        it("bounds a box by its 4 corners, both ways", () => {
          const box = sceneBoundsToViewportBox([100, 50, 300, 120], view);
          const w = 200 * zoom.value;
          const h = 70 * zoom.value;
          const cos = Math.abs(Math.cos(viewpointRotation));
          const sin = Math.abs(Math.sin(viewpointRotation));
          const centre = sceneCoordsToViewportCoords(
            { sceneX: 200, sceneY: 85 },
            view,
          );

          expect(box.right - box.left).toBeCloseTo(w * cos + h * sin);
          expect(box.bottom - box.top).toBeCloseTo(w * sin + h * cos);
          expect((box.left + box.right) / 2).toBeCloseTo(centre.x);
          expect((box.top + box.bottom) / 2).toBeCloseTo(centre.y);

          const [x1, y1, x2, y2] = viewportBoxToSceneBounds(
            { left: 130, top: 90, right: 330, bottom: 390 },
            view,
          );
          const boxCentre = viewportCoordsToSceneCoords(
            { clientX: 230, clientY: 240 },
            view,
          );
          expect((x1 + x2) / 2).toBeCloseTo(boxCentre.x);
          expect((y1 + y2) / 2).toBeCloseTo(boxCentre.y);
          expect((x2 - x1) * zoom.value).toBeCloseTo(200 * cos + 300 * sin);
          expect((y2 - y1) * zoom.value).toBeCloseTo(200 * sin + 300 * cos);
        });

        it("turns a canvas and a CSS box the same way, and can cancel it", () => {
          let matrix = [1, 0, 0, 1];
          const multiply = (a: number, b: number, c: number, d: number) => {
            const [m, n, o, p] = matrix;
            matrix = [
              m * a + o * b,
              n * a + p * b,
              m * c + o * d,
              n * c + p * d,
            ];
          };
          const context = {
            scale: (x: number, y: number) => multiply(x, 0, 0, y),
            rotate: (angle: number) =>
              multiply(
                Math.cos(angle),
                Math.sin(angle),
                -Math.sin(angle),
                Math.cos(angle),
              ),
          } as CanvasRenderingContext2D;
          const expectOrientation = () => {
            const [a, b, c, d] = matrix;
            expectVector({ x: a, y: b }, orient(1, 0));
            expectVector({ x: c, y: d }, orient(0, 1));
          };

          applyViewOrientation(context, view);
          expectOrientation();
          undoViewOrientation(context, view);
          expectVector({ x: matrix[0], y: matrix[1] }, { x: 1, y: 0 });
          expectVector({ x: matrix[2], y: matrix[3] }, { x: 0, y: 1 });

          matrix = [1, 0, 0, 1];
          // CSS transform functions multiply left to right, as canvas calls do
          for (const [, name, args] of getViewOrientationCSS(view).matchAll(
            /(rotate|scale)\((.+?)\)/g,
          )) {
            const [x, y] = args.split(",").map(parseFloat);
            if (name === "rotate") {
              context.rotate(x);
            } else {
              context.scale(x, y);
            }
          }
          expectOrientation();
        });
      },
    );

    it("gives exact numbers at a right angle", () => {
      const view = { viewpointRotation: (Math.PI / 2) as Radians };
      expect(sceneToViewDirection({ x: 5, y: 0 }, view)).toEqual({
        x: 0,
        y: 5,
      });
      expect(viewToSceneDirection({ x: 5, y: 0 }, view)).toEqual({
        x: 0,
        y: -5,
      });
    });

    it.each([
      [0, 0],
      [-0, 0],
      [Math.PI, Math.PI],
      [-Math.PI, Math.PI],
      [1.5 * Math.PI, -0.5 * Math.PI],
      [2 * Math.PI, 0],
      [-0.25 * Math.PI, -0.25 * Math.PI],
      [5 * Math.PI, Math.PI],
    ])("normalizes %s to %s", (angle, expected) => {
      const normalized = normalizeViewRotation(angle as Radians);
      expect(normalized).toBeCloseTo(expected);
      expect(Object.is(normalized, -0)).toBe(false);
    });
  });

  describe("cross-document element guards", () => {
    it("uses constructors from the target element's window", () => {
      const iframe = document.createElement("iframe");
      document.body.append(iframe);

      const iframeDocument = iframe.contentDocument!;
      const iframeWindow = iframe.contentWindow!;
      const textarea = iframeDocument.createElement("textarea");
      const button = iframeDocument.createElement("button");
      const toolIcon = iframeDocument.createElement("div");
      toolIcon.className = "ToolIcon__icon";

      expect(textarea).not.toBeInstanceOf(HTMLTextAreaElement);
      expect(textarea).toBeInstanceOf(
        (iframeWindow as Window & typeof globalThis).HTMLTextAreaElement,
      );
      expect(isInputLike(textarea)).toBe(true);
      expect(isWritableElement(textarea)).toBe(true);
      expect(isInteractive(button)).toBe(true);
      expect(isToolIcon(toolIcon)).toBe(true);

      iframeDocument.body.append(textarea);
      expect(getNearestScrollableContainer(textarea)).toBe(iframeDocument);

      iframe.remove();
    });
  });

  describe("isTransparent()", () => {
    it("should return true when color is rgb transparent", () => {
      expect(isTransparent("#ff00")).toEqual(true);
      expect(isTransparent("#fff00000")).toEqual(true);
      expect(isTransparent("transparent")).toEqual(true);
    });

    it("should return false when color is not transparent", () => {
      expect(isTransparent("#ced4da")).toEqual(false);
    });
  });

  describe("reduceToCommonValue()", () => {
    it("should return the common value when all values are the same", () => {
      expect(reduceToCommonValue([1, 1])).toEqual(1);
      expect(reduceToCommonValue([0, 0])).toEqual(0);
      expect(reduceToCommonValue(["a", "a"])).toEqual("a");
      expect(reduceToCommonValue(new Set([1]))).toEqual(1);
      expect(reduceToCommonValue([""])).toEqual("");
      expect(reduceToCommonValue([0])).toEqual(0);

      const o = {};
      expect(reduceToCommonValue([o, o])).toEqual(o);

      expect(
        reduceToCommonValue([{ a: 1 }, { a: 1, b: 2 }], (o) => o.a),
      ).toEqual(1);
      expect(
        reduceToCommonValue(new Set([{ a: 1 }, { a: 1, b: 2 }]), (o) => o.a),
      ).toEqual(1);
    });

    it("should return `null` when values are different", () => {
      expect(reduceToCommonValue([1, 2, 3])).toEqual(null);
      expect(reduceToCommonValue(new Set([1, 2]))).toEqual(null);
      expect(reduceToCommonValue([{ a: 1 }, { a: 2 }], (o) => o.a)).toEqual(
        null,
      );
    });

    it("should return `null` when some values are nullable", () => {
      expect(reduceToCommonValue([1, null, 1])).toEqual(null);
      expect(reduceToCommonValue([null, 1])).toEqual(null);
      expect(reduceToCommonValue([1, undefined])).toEqual(null);
      expect(reduceToCommonValue([undefined, 1])).toEqual(null);
      expect(reduceToCommonValue([null])).toEqual(null);
      expect(reduceToCommonValue([undefined])).toEqual(null);
      expect(reduceToCommonValue([])).toEqual(null);
    });
  });

  describe("mapFind()", () => {
    it("should return the first mapped non-null element", () => {
      {
        let counter = 0;

        const result = mapFind(["a", "b", "c"], (value) => {
          counter++;
          return value === "b" ? 42 : null;
        });
        expect(result).toEqual(42);
        expect(counter).toBe(2);
      }

      expect(mapFind([1, 2], (value) => value * 0)).toBe(0);
      expect(mapFind([1, 2], () => false)).toBe(false);
      expect(mapFind([1, 2], () => "")).toBe("");
    });

    it("should return undefined if no mapped element is found", () => {
      expect(mapFind([1, 2], () => undefined)).toBe(undefined);
      expect(mapFind([1, 2], () => null)).toBe(undefined);
    });
  });

  describe("throttleRAF()", () => {
    let frameCallbacks: Map<number, RafCallback>;
    let nextFrameId: number;

    const runScheduledFrame = (timestamp = 16) => {
      const callbacks = [...frameCallbacks.values()];
      frameCallbacks.clear();
      callbacks.forEach((callback) => callback(timestamp));
    };

    beforeEach(() => {
      frameCallbacks = new Map();
      nextFrameId = 0;

      vi.spyOn(window, "requestAnimationFrame").mockImplementation(
        (callback) => {
          const frameId = ++nextFrameId;
          frameCallbacks.set(frameId, callback);
          return frameId;
        },
      );

      vi.spyOn(window, "cancelAnimationFrame").mockImplementation((frameId) => {
        frameCallbacks.delete(frameId);
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("should invoke the callback with the last args from the same frame", () => {
      const fn = vi.fn();
      const throttled = throttleRAF(fn);

      throttled("first", 1);
      throttled("second", 2);
      throttled("last", 3);

      expect(fn).not.toHaveBeenCalled();
      expect(window.requestAnimationFrame).toHaveBeenCalledTimes(1);

      runScheduledFrame();

      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn).toHaveBeenCalledWith("last", 3);
    });

    it("should flush the pending callback immediately", () => {
      const fn = vi.fn();
      const throttled = throttleRAF(fn);

      throttled("first");
      throttled("last");

      throttled.flush();

      expect(window.cancelAnimationFrame).toHaveBeenCalledTimes(1);
      expect(fn).toHaveBeenCalledTimes(1);
      expect(fn).toHaveBeenCalledWith("last");

      runScheduledFrame();

      expect(fn).toHaveBeenCalledTimes(1);
    });

    it("should cancel the pending callback", () => {
      const fn = vi.fn();
      const throttled = throttleRAF(fn);

      throttled("first");
      throttled("last");

      throttled.cancel();

      expect(window.cancelAnimationFrame).toHaveBeenCalledTimes(1);

      runScheduledFrame();

      expect(fn).not.toHaveBeenCalled();
    });
  });
});
