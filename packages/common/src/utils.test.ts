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

// Import directly to avoid the @excalidraw/common throttleRAF mock from setupTests.ts.
import {
  applyViewOrientation,
  getSceneBoxVisualTopLeft,
  getViewOrientationCSS,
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
      })),
    );

    it("ignores the flip of an axis whose size is not known", () => {
      const point = { x: 100, y: 50 };
      const viewpointFlip = { horizontal: true, vertical: true };

      expect(viewportPointToUprightPoint(point, { viewpointFlip })).toEqual(
        point,
      );
      expect(
        viewportPointToUprightPoint(point, { viewpointFlip, width: 800 }),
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
