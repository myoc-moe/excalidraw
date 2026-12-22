import { applyZoomAndViewpointFlip } from "./viewpoint";

describe("MyOC regression: viewpoint canvas transform", () => {
  it.each([
    { horizontal: false, vertical: false },
    { horizontal: true, vertical: false },
    { horizontal: false, vertical: true },
    { horizontal: true, vertical: true },
  ])("zooms, and reflects about the view centre, with the flip %o", (flip) => {
    // the canvas transform on each axis: screen = scale * scene + offset
    const x = { scale: 1, offset: 0 };
    const y = { scale: 1, offset: 0 };
    const context = {
      scale: (scaleX: number, scaleY: number) => {
        x.scale *= scaleX;
        y.scale *= scaleY;
      },
      translate: (dx: number, dy: number) => {
        x.offset += x.scale * dx;
        y.offset += y.scale * dy;
      },
    } as CanvasRenderingContext2D;

    applyZoomAndViewpointFlip(context, {
      width: 800,
      height: 600,
      zoom: { value: 2 as any },
      viewpointFlip: flip,
    });

    expect(x).toEqual(
      flip.horizontal ? { scale: -2, offset: 800 } : { scale: 2, offset: 0 },
    );
    expect(y).toEqual(
      flip.vertical ? { scale: -2, offset: 600 } : { scale: 2, offset: 0 },
    );
  });
});
