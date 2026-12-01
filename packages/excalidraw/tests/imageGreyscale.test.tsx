import React from "react";

import { MIME_TYPES, reseed } from "@excalidraw/common";
import {
  CaptureUpdateAction,
  getImageSourceCSSFilter,
} from "@excalidraw/element";

import type {
  ExcalidrawElement,
  ExcalidrawImageElement,
  FileId,
} from "@excalidraw/element/types";

import { actionToggleImageGreyscale } from "../actions";
import { restoreElements } from "../data/restore";
import { Excalidraw } from "../index";
import { DEFAULT_BINDINGS } from "../keymap";
import { exportScene } from "../scene/export";

import { API } from "./helpers/api";
import { Keyboard, UI } from "./helpers/ui";
import {
  act,
  fireEvent,
  GlobalTestState,
  mockBoundingClientRect,
  render,
  restoreOriginalGetBoundingClientRect,
  screen,
  unmountComponent,
} from "./test-utils";

import type { BinaryFiles, DataURL } from "../types";

// MyOC: a greyscale toggle for image elements. One item for image-only
// selections: all colour turns greyscale on; all greyscale, or a mix, turns it
// off for every selected image.

const GREYSCALE = getImageSourceCSSFilter({ greyscale: true, invert: false })!;

const createImage = (id: string, x: number, greyscale = false) =>
  API.createElement({
    type: "image",
    id,
    fileId: `file_${id}`,
    x,
    y: 0,
    width: 100,
    height: 100,
    greyscale,
  });

const openImageContextMenu = () =>
  fireEvent.contextMenu(GlobalTestState.interactiveCanvas, {
    button: 2,
    clientX: 50,
    clientY: 50,
  });

const getGreyscaleMenuItem = () =>
  UI.queryContextMenu()?.querySelector(
    'li[data-testid="toggleImageGreyscale"]',
  ) as HTMLElement | null;

const getContextMenuItems = () =>
  Array.from(UI.queryContextMenu()?.querySelectorAll("li") ?? []).map(
    (item) => item.dataset.testid!,
  );

const greyscaleOf = (...ids: string[]) =>
  ids.map(
    (id) =>
      (API.getElement({ id } as ExcalidrawElement) as ExcalidrawImageElement)
        .greyscale,
  );

unmountComponent();

describe("MyOC regression: image greyscale toggle", () => {
  beforeAll(() => {
    mockBoundingClientRect();
  });

  afterAll(() => {
    restoreOriginalGetBoundingClientRect();
  });

  beforeEach(async () => {
    localStorage.clear();
    reseed(7);
    await render(
      <Excalidraw
        handleKeyboardGlobally={true}
        initialData={{ appState: { myocSimplifiedMode: false } }}
      />,
    );
  });

  it("new images are in colour", () => {
    expect(createImage("a", 0).greyscale).toBe(false);
  });

  it("all colour: the item turns greyscale on for every selected image", () => {
    const images = [createImage("a", 0), createImage("b", 110)];
    API.setElements(images);
    API.setSelectedElements(images);

    openImageContextMenu();
    const item = getGreyscaleMenuItem()!;
    expect(item.textContent).toContain("Turn greyscale on");

    fireEvent.click(item);
    expect(greyscaleOf("a", "b")).toEqual([true, true]);
  });

  it("all greyscale: the item turns greyscale off", () => {
    const images = [createImage("a", 0, true), createImage("b", 110, true)];
    API.setElements(images);
    API.setSelectedElements(images);

    openImageContextMenu();
    const item = getGreyscaleMenuItem()!;
    expect(item.textContent).toContain("Turn greyscale off");

    fireEvent.click(item);
    expect(greyscaleOf("a", "b")).toEqual([false, false]);
  });

  it("mixed: the item turns greyscale off for every selected image", () => {
    const images = [
      createImage("a", 0, true),
      createImage("b", 110),
      createImage("c", 220),
    ];
    API.setElements(images);
    API.setSelectedElements(images);

    openImageContextMenu();
    const item = getGreyscaleMenuItem()!;
    expect(item.textContent).toContain("Turn greyscale off");

    fireEvent.click(item);
    expect(greyscaleOf("a", "b", "c")).toEqual([false, false, false]);
  });

  it("works on a single image and leaves unselected images alone", () => {
    const a = createImage("a", 0);
    const b = createImage("b", 300);
    API.setElements([a, b]);
    API.setSelectedElements([a]);

    openImageContextMenu();
    fireEvent.click(getGreyscaleMenuItem()!);
    expect(greyscaleOf("a", "b")).toEqual([true, false]);
  });

  it("sits with the image layout actions, after cut/copy/paste", () => {
    const images = [createImage("a", 0), createImage("b", 110)];
    API.setElements(images);
    API.setSelectedElements(images);

    openImageContextMenu();
    const items = getContextMenuItems();
    expect(items.indexOf("paste")).toBeLessThan(
      items.indexOf("arrangeElements"),
    );
    expect(items.indexOf("normaliseElements") + 1).toBe(
      items.indexOf("toggleImageGreyscale"),
    );
    expect(items.indexOf("toggleImageGreyscale")).toBeLessThan(
      items.indexOf("wrapSelectionInFrame"),
    );
  });

  it("is not offered when the selection has a non-image", () => {
    const image = createImage("a", 0);
    const rectangle = API.createElement({
      type: "rectangle",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
    API.setElements([image, rectangle]);
    API.setSelectedElements([image, rectangle]);

    openImageContextMenu();
    expect(getGreyscaleMenuItem()).toBeNull();
  });

  it("is one undo step", () => {
    const images = [createImage("a", 0, true), createImage("b", 110)];
    API.updateScene({
      elements: images,
      captureUpdate: CaptureUpdateAction.IMMEDIATELY,
    });
    API.setSelectedElements(images);

    API.executeAction(actionToggleImageGreyscale);
    expect(greyscaleOf("a", "b")).toEqual([false, false]);

    Keyboard.undo();
    expect(greyscaleOf("a", "b")).toEqual([true, false]);

    Keyboard.redo();
    expect(greyscaleOf("a", "b")).toEqual([false, false]);
  });

  it("shows a pressed toggle in the actions panel when all are greyscale", () => {
    const image = createImage("a", 0, true);
    API.setElements([image]);
    API.setSelectedElements([image]);

    const button = screen.getByTestId("toggleImageGreyscale");
    expect(button.getAttribute("aria-label")).toBe("Turn greyscale off");
    expect(button.getAttribute("aria-pressed")).toBe("true");

    act(() => {
      fireEvent.click(button);
    });
    expect(greyscaleOf("a")).toEqual([false]);
  });

  it("has a keymap binding with no default key", () => {
    expect(DEFAULT_BINDINGS["action:toggleImageGreyscale"].keys).toEqual([]);
  });
});

describe("MyOC regression: image greyscale toggle by a user key", () => {
  it("runs from a key bound in the keymap", async () => {
    unmountComponent();
    await render(
      <Excalidraw
        handleKeyboardGlobally={true}
        keymap={{ "action:toggleImageGreyscale": ["Alt+G"] }}
      />,
    );
    const image = createImage("a", 0);
    API.setElements([image]);
    API.setSelectedElements([image]);

    Keyboard.withModifierKeys({ alt: true }, () => {
      Keyboard.keyPress("g");
    });
    expect(greyscaleOf("a")).toEqual([true]);
  });
});

describe("MyOC regression: image greyscale restore", () => {
  it("loads scenes without the field in colour, and keeps true", () => {
    const { greyscale: _, ...legacy } = createImage("a", 0);
    const [restoredLegacy, restoredGreyscale] = restoreElements(
      [legacy as never, createImage("b", 0, true)],
      null,
    ) as ExcalidrawImageElement[];
    expect(restoredLegacy.greyscale).toBe(false);
    expect(restoredGreyscale.greyscale).toBe(true);
  });
});

describe("MyOC regression: image greyscale SVG export", () => {
  const files = (mimeType: string): BinaryFiles => ({
    ["file_a" as FileId]: {
      id: "file_a" as FileId,
      mimeType: mimeType as never,
      dataURL: `data:${mimeType};base64,AAAA` as DataURL,
      created: 1,
      fileName: "a",
    },
  });

  const run = (
    element: ExcalidrawImageElement,
    opts: { mimeType?: string; dark?: boolean; spoiler?: boolean } = {},
  ) =>
    exportScene({
      type: "svg",
      data: {
        elements: [element] as never,
        appState: { viewBackgroundColor: "#ffffff" } as never,
        files: files(opts.mimeType ?? MIME_TYPES.png),
      },
      config: {
        canvasBackgroundColor: false,
        theme: opts.dark ? "dark" : "light",
        spoileredFileIds: opts.spoiler ? ["file_a" as FileId] : undefined,
      },
    });

  it("puts the greyscale filter on a greyscale image only", async () => {
    const grey = await run(createImage("a", 0, true));
    const colour = await run(createImage("a", 0));
    expect(grey.querySelector("g[filter]")?.getAttribute("filter")).toBe(
      GREYSCALE,
    );
    expect(colour.querySelector("[filter]")).toBeNull();
  });

  it("combines it with the dark theme filter of an SVG file", async () => {
    const svg = await run(createImage("a", 0, true), {
      mimeType: MIME_TYPES.svg,
      dark: true,
    });
    expect(svg.querySelector("g[filter]")?.getAttribute("filter")).toBe(
      getImageSourceCSSFilter({ greyscale: true, invert: true }),
    );
  });

  it("greyscales the spoiler cover", async () => {
    const element = API.createElement({
      type: "image",
      id: "a",
      fileId: "file_a",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      greyscale: true,
      thumbHash: "1QcSHQRnh493V4dIh4eXh1h4kJUI",
    });
    const svg = await run(element, {
      mimeType: MIME_TYPES.svg,
      dark: true,
      spoiler: true,
    });
    expect(svg.outerHTML).not.toContain("base64,AAAA");
    // greyscale only: the dark theme inversion is for the file, not the cover
    expect(svg.querySelector("g[filter]")?.getAttribute("filter")).toBe(
      GREYSCALE,
    );
  });
});
