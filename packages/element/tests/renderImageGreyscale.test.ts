import rough from "roughjs/bin/rough";
import { rgbaToThumbHash } from "thumbhash";
import { vi } from "vitest";

import {
  arrayToMap,
  DARK_THEME_FILTER,
  MIME_TYPES,
  THEME,
} from "@excalidraw/common";

import type {
  AppClassProperties,
  SpoilerVisibility,
  StaticCanvasAppState,
} from "@excalidraw/excalidraw/types";
import type {
  RenderableElementsMap,
  StaticCanvasRenderConfig,
} from "@excalidraw/excalidraw/scene/types";

import { getThumbHashPlaceholder } from "../src/image";
import { newElementWith } from "../src/mutateElement";
import { newImageElement } from "../src/newElement";
import {
  getImageSourceCSSFilter,
  IMAGE_GREYSCALE_FILTER,
  renderElement,
} from "../src/renderElement";

import type {
  ExcalidrawImageElement,
  FileId,
  NonDeleted,
  NonDeletedSceneElementsMap,
} from "../src/types";

// MyOC: a greyscale image draws everything that stands for its pixels in
// greyscale: the file, a GIF frame, the progressive-load thumbnail, the
// ThumbHash placeholder and the spoiler cover. The spoiler button is not
// filtered. The tests read the canvas `filter` at each draw.

const FILE_ID = "greyscale-file" as FileId;
const GREYSCALE = IMAGE_GREYSCALE_FILTER;

const createImage = (naturalWidth = 800, naturalHeight = 600) => {
  const image = new Image();
  Object.defineProperty(image, "naturalWidth", { value: naturalWidth });
  Object.defineProperty(image, "naturalHeight", { value: naturalHeight });
  return image;
};

// a different shade gives a different hash, so each test has its own blur
const createThumbHash = (shade: number) => {
  const rgba = new Uint8Array(32 * 24 * 4).fill(shade);
  const bytes = rgbaToThumbHash(32, 24, rgba);
  return btoa(String.fromCharCode(...bytes));
};

const createElement = (
  opts: {
    greyscale?: boolean;
    thumbHash?: string | null;
    status?: ExcalidrawImageElement["status"];
    x?: number;
  } = {},
) =>
  newImageElement({
    type: "image",
    x: opts.x ?? 0,
    y: 0,
    width: 400,
    height: 300,
    status: opts.status ?? "saved",
    fileId: FILE_ID,
    thumbHash: opts.thumbHash ?? null,
    greyscale: opts.greyscale,
  });

const renderImages = (
  elements: NonDeleted<ExcalidrawImageElement>[],
  imageCache: AppClassProperties["imageCache"],
  opts: {
    isExporting?: boolean;
    theme?: typeof THEME.LIGHT | typeof THEME.DARK;
    imageTransitionDuration?: number;
    spoileredFiles?: Map<FileId, SpoilerVisibility>;
  } = {},
) => {
  const theme = opts.theme ?? THEME.LIGHT;
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d")!;
  const elementsMap = arrayToMap(elements);
  const { spoileredFiles } = opts;
  const renderConfig: StaticCanvasRenderConfig = {
    canvasBackgroundColor: "#ffffff",
    scale: 1,
    imageCache,
    imageTransitionDuration: opts.imageTransitionDuration,
    spoiler: spoileredFiles && {
      isFileHidden: (fileId) => spoileredFiles.get(fileId) === "hidden",
      overlay: {
        label: "Show spoiler",
        getHoveredElementId: () => null,
        hasCenterStatus: () => false,
        viewpointFlip: { horizontal: false, vertical: false },
      },
    },
    renderGrid: false,
    isExporting: opts.isExporting ?? true,
    embedsValidationStatus: new Map(),
    elementsPendingErasure: new Set(),
    pendingFlowchartNodes: null,
    theme,
  };
  const appState = {
    zoom: { value: 1 },
    scrollX: 0,
    scrollY: 0,
    frameRendering: {
      enabled: false,
      outline: false,
      name: false,
      clip: false,
    },
    openDialog: null,
    selectedElementIds: {},
    hoveredElementIds: {},
    croppingElementId: null,
    shouldCacheIgnoreZoom: false,
    theme,
    viewBackgroundColor: "#ffffff",
    width: 1000,
    height: 800,
    viewpointFlip: { horizontal: false, vertical: false },
  } as unknown as StaticCanvasAppState;

  for (const element of elements) {
    renderElement(
      element,
      elementsMap as unknown as RenderableElementsMap,
      elementsMap as unknown as NonDeletedSceneElementsMap,
      rough.canvas(canvas),
      context,
      renderConfig,
      appState,
    );
  }
};

const createCache = (
  image: HTMLImageElement,
  extra: Record<string, unknown> = {},
): AppClassProperties["imageCache"] =>
  new Map([[FILE_ID, { image, mimeType: MIME_TYPES.jpg, ...extra }]]);

describe("MyOC regression: greyscale image render", () => {
  /** [source, filter at the draw] of every drawImage call */
  let draws: [CanvasImageSource, string][];
  /** [text, filter at the draw] of every fillText call */
  let texts: [string, string][];
  let drawImage: ReturnType<typeof vi.spyOn>;
  let fillText: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    draws = [];
    texts = [];
    // the canvas mock binds prototype methods when a context is made, so the
    // spies must exist before renderElement creates its element canvas
    drawImage = vi
      .spyOn(CanvasRenderingContext2D.prototype, "drawImage")
      .mockImplementation(function (
        this: CanvasRenderingContext2D,
        source: CanvasImageSource,
      ) {
        draws.push([source, this.filter]);
      } as never);
    fillText = vi
      .spyOn(CanvasRenderingContext2D.prototype, "fillText")
      .mockImplementation(function (
        this: CanvasRenderingContext2D,
        text: string,
      ) {
        texts.push([text, this.filter]);
      } as never);
  });

  afterEach(() => {
    drawImage.mockRestore();
    fillText.mockRestore();
  });

  const filtersOf = (source: CanvasImageSource) =>
    draws.filter(([drawn]) => drawn === source).map(([, filter]) => filter);

  it("combines the greyscale and dark theme filters", () => {
    expect(getImageSourceCSSFilter({ greyscale: false, invert: false })).toBe(
      null,
    );
    expect(getImageSourceCSSFilter({ greyscale: true, invert: false })).toBe(
      GREYSCALE,
    );
    expect(getImageSourceCSSFilter({ greyscale: true, invert: true })).toBe(
      `${GREYSCALE} ${DARK_THEME_FILTER}`,
    );
  });

  it("draws a greyscale image with the greyscale filter, a colour one without", () => {
    const image = createImage();
    renderImages([createElement({ greyscale: true })], createCache(image));
    renderImages([createElement()], createCache(image));
    expect(filtersOf(image)).toEqual([GREYSCALE, "none"]);
  });

  it("greyscales and inverts an SVG file in the dark theme", () => {
    const image = createImage();
    renderImages(
      [createElement({ greyscale: true })],
      createCache(image, { mimeType: MIME_TYPES.svg }),
      { theme: THEME.DARK },
    );
    expect(filtersOf(image)).toEqual([`${GREYSCALE} ${DARK_THEME_FILTER}`]);
  });

  it("greyscales the progressive-load placeholder during the cross-fade", () => {
    const image = createImage();
    const placeholderImage = createImage(80, 60);
    renderImages(
      [createElement({ greyscale: true })],
      createCache(image, {
        placeholderImage,
        transitionStart: performance.now(),
      }),
      { isExporting: false, imageTransitionDuration: 100_000 },
    );
    expect(filtersOf(placeholderImage)).toEqual([GREYSCALE]);
    expect(filtersOf(image)).toEqual([GREYSCALE]);
  });

  it("greyscales the ThumbHash placeholder of a loading image", () => {
    const element = createElement({
      greyscale: true,
      status: "pending",
      thumbHash: createThumbHash(11),
    });
    const blur = getThumbHashPlaceholder(element.thumbHash!)!;
    renderImages([element], new Map());
    expect(filtersOf(blur)).toEqual([GREYSCALE]);
  });

  it("keeps the shared ThumbHash canvas in colour for a colour copy", () => {
    const thumbHash = createThumbHash(22);
    const blur = getThumbHashPlaceholder(thumbHash)!;
    renderImages(
      [
        createElement({ greyscale: true, status: "pending", thumbHash }),
        createElement({ status: "pending", thumbHash, x: 500 }),
      ],
      new Map(),
    );
    expect(filtersOf(blur)).toEqual([GREYSCALE, "none"]);
  });

  it("greyscales the spoiler cover but not the spoiler button", () => {
    const element = createElement({
      greyscale: true,
      thumbHash: createThumbHash(33),
    });
    const blur = getThumbHashPlaceholder(element.thumbHash!)!;
    const image = createImage();
    renderImages([element], createCache(image), {
      isExporting: false,
      spoileredFiles: new Map([[FILE_ID, "hidden"]]),
    });
    expect(filtersOf(blur)).toEqual([GREYSCALE]);
    expect(filtersOf(image)).toEqual([]);
    expect(texts.length).toBeGreaterThan(0);
    expect(texts.every(([, filter]) => filter === "none")).toBe(true);
  });

  it("redraws the cached element bitmap when greyscale changes", () => {
    const image = createImage();
    const cache = createCache(image);
    const element = createElement();
    renderImages([element], cache, { isExporting: false });
    renderImages([newElementWith(element, { greyscale: true })], cache, {
      isExporting: false,
    });
    expect(filtersOf(image)).toEqual(["none", GREYSCALE]);

    // an in-place change keeps the element object (the bitmap cache key)
    const mutable = createElement();
    renderImages([mutable], cache, { isExporting: false });
    (mutable as { greyscale: boolean }).greyscale = true;
    renderImages([mutable], cache, { isExporting: false });
    expect(filtersOf(image)).toEqual(["none", GREYSCALE, "none", GREYSCALE]);
  });
});
