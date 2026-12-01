import rough from "roughjs/bin/rough";
import { vi } from "vitest";

import { arrayToMap, MIME_TYPES, THEME } from "@excalidraw/common";

import type {
  AppClassProperties,
  StaticCanvasAppState,
} from "@excalidraw/excalidraw/types";
import type {
  RenderableElementsMap,
  StaticCanvasRenderConfig,
} from "@excalidraw/excalidraw/scene/types";

import { newImageElement } from "../src/newElement";
import { renderElement } from "../src/renderElement";

import type { FileId, NonDeletedSceneElementsMap } from "../src/types";

// MyOC: Safari has no canvas `filter`, so a greyscale (or dark-theme SVG)
// image goes through a temp canvas whose pixels are rewritten.
vi.mock("@excalidraw/common", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@excalidraw/common")>()),
  isSafari: true,
}));

const FILE_ID = "safari-file" as FileId;

const render = (
  greyscale: boolean,
  mimeType: string,
  theme: typeof THEME.LIGHT | typeof THEME.DARK,
) => {
  const image = new Image();
  Object.defineProperty(image, "naturalWidth", { value: 4 });
  Object.defineProperty(image, "naturalHeight", { value: 4 });
  const element = newImageElement({
    type: "image",
    x: 0,
    y: 0,
    width: 4,
    height: 4,
    status: "saved",
    fileId: FILE_ID,
    greyscale,
  });
  const elementsMap = arrayToMap([element]);
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d")!;
  const imageCache: AppClassProperties["imageCache"] = new Map([
    [FILE_ID, { image, mimeType } as never],
  ]);
  renderElement(
    element,
    elementsMap as unknown as RenderableElementsMap,
    elementsMap as unknown as NonDeletedSceneElementsMap,
    rough.canvas(canvas),
    context,
    {
      canvasBackgroundColor: "#ffffff",
      scale: 1,
      imageCache,
      renderGrid: false,
      isExporting: true,
      embedsValidationStatus: new Map(),
      elementsPendingErasure: new Set(),
      pendingFlowchartNodes: null,
      theme,
    } as StaticCanvasRenderConfig,
    {
      zoom: { value: 1 },
      scrollX: 0,
      scrollY: 0,
      frameRendering: {
        enabled: false,
        outline: false,
        name: false,
        clip: false,
      },
      selectedElementIds: {},
      theme,
      viewpointFlip: { horizontal: false, vertical: false },
    } as unknown as StaticCanvasAppState,
  );
  return image;
};

describe("MyOC regression: greyscale image render on Safari", () => {
  let written: Uint8ClampedArray[];
  let filters: string[];
  const spies: { mockRestore: () => void }[] = [];

  beforeEach(() => {
    written = [];
    filters = [];
    spies.push(
      vi
        .spyOn(CanvasRenderingContext2D.prototype, "getImageData")
        .mockImplementation(
          () =>
            ({
              // one red pixel
              data: new Uint8ClampedArray([255, 0, 0, 255]),
            } as ImageData),
        ),
      vi
        .spyOn(CanvasRenderingContext2D.prototype, "putImageData")
        .mockImplementation((imageData: ImageData) => {
          written.push(imageData.data);
        }),
      vi
        .spyOn(CanvasRenderingContext2D.prototype, "drawImage")
        .mockImplementation(function (this: CanvasRenderingContext2D) {
          filters.push(this.filter);
        } as never),
    );
  });

  afterEach(() => {
    spies.splice(0).forEach((spy) => spy.mockRestore());
  });

  it("writes luminance greys and sets no canvas filter", () => {
    render(true, MIME_TYPES.jpg, THEME.LIGHT);
    const grey = Math.round(0.2126 * 255);
    expect([...written[0]]).toEqual([grey, grey, grey, 255]);
    expect(filters.every((filter) => filter === "none")).toBe(true);
  });

  it("greyscales, then inverts, a dark-theme SVG file", () => {
    render(true, MIME_TYPES.svg, THEME.DARK);
    const grey = Math.round(0.2126 * 255);
    expect([...written[0]]).toEqual([255 - grey, 255 - grey, 255 - grey, 255]);
  });

  it("leaves a colour raster image on the direct path", () => {
    render(false, MIME_TYPES.jpg, THEME.LIGHT);
    expect(written).toEqual([]);
  });
});
