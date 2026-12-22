import {
  applyViewOrientation,
  flipVector,
  getSceneBoxVisualTopLeft,
  getViewOrientationCSS,
  sceneCoordsToViewportCoords,
  sceneVectorToViewportVector,
  viewportBoxToSceneBounds,
  viewportCoordsToSceneCoords,
  viewportPointToUprightPoint,
  viewportVectorToSceneVector,
} from "./viewTransform";

describe("@excalidraw/common/viewTransform", () => {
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

        expect(flipVector(vector, view)).toEqual({
          x: 12 * signX,
          y: -8 * signY,
        });
        expect(sceneVectorToViewportVector(vector, view)).toEqual({
          x: 12 * signX * zoom.value,
          y: -8 * signY * zoom.value,
        });
        expect(flipVector(flipVector(vector, view), view)).toEqual(vector);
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

      it("turns a canvas and a CSS box like a vector, and cancels it the second time", () => {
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

        applyViewOrientation(context, view);
        expect(scale).toEqual([1, 1]);
      });
    });
  });
});
