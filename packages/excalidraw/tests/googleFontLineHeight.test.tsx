import fs from "fs";
import path from "path";

import React from "react";
import { vi } from "vitest";

import {
  FONT_FAMILY,
  getLineHeight,
  KEYS,
  toGoogleFontFamily,
} from "@excalidraw/common";

import type { GoogleFontFamily } from "@excalidraw/common";
import type { ExcalidrawTextElement } from "@excalidraw/element/types";

import { actionChangeFontFamily } from "../actions/actionProperties";
import { createRedoAction, createUndoAction } from "../actions/actionHistory";
import { createPasteEvent } from "../clipboard";
import { Fonts } from "../fonts";
import { Excalidraw } from "../index";
import { getWoff2FontMetrics } from "../subset/subset-main";

import { getTextEditor, updateTextEditor } from "./queries/dom";
import { API } from "./helpers/api";
import { Keyboard, Pointer } from "./helpers/ui";
import {
  act,
  GlobalTestState,
  render,
  screen,
  unmountComponent,
  waitFor,
} from "./test-utils";

const { h } = window;
const mouse = new Pointer("mouse");

const FONT_SIZE = 20;
const FALLBACK_LINE_HEIGHT = 1.25;

const fontFile = fs.readFileSync(
  path.resolve(
    __dirname,
    "../fonts/Lilita/Lilita-Regular-i7dPIFZ9Zz-WBtRtedDbYEF8RXi4EwQ.woff2",
  ),
);
const fontBuffer = () =>
  fontFile.buffer.slice(
    fontFile.byteOffset,
    fontFile.byteOffset + fontFile.byteLength,
  ) as ArrayBuffer;

let fontLineHeight: number;
/** resolves the requests of the font file; a font face doesn't need it here */
let serveFontFile: () => void;
let failFontFile: () => void;
let familyCount = 0;
/** new for each test, as the loaded fonts are kept for the whole session */
let family: GoogleFontFamily;

/**
 * Makes `document.fonts` answer as Chromium and Firefox do: `check` is true
 * for a family without faces, false until its faces are loaded.
 */
const mockFontFaceSet = () => {
  const fonts = document.fonts as any;
  fonts.delete = vi.fn();
  const faces = new Set<any>();
  const facesOf = (font: string) =>
    [...faces].filter((face) => font.includes(face.family));

  vi.spyOn(fonts, "add").mockImplementation((face) => faces.add(face));
  vi.spyOn(fonts, "has").mockImplementation((face) => faces.has(face));
  vi.spyOn(fonts, "check").mockImplementation((font) =>
    facesOf(font as string).every((face) => face.status === "loaded"),
  );
  vi.spyOn(fonts, "load").mockImplementation(async (font) => {
    const matching = facesOf(font as string);
    for (const face of matching) {
      face.status = "loaded";
      face.weight = "400";
    }
    return matching;
  });
};

const mockGoogleFonts = () => {
  const fileServed = new Promise<void>((resolve, reject) => {
    serveFontFile = resolve;
    failFontFile = () => reject(new Error("offline"));
  });
  fileServed.catch(() => {});
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const url = new URL(String(input));
    if (url.hostname === "fonts.googleapis.com") {
      const name = url.searchParams.get("family")!.split(":")[0];
      return {
        ok: true,
        text: async () => `@font-face {
          font-family: '${name}';
          font-weight: 400;
          src: url(https://fonts.gstatic.com/s/font.woff2) format('woff2');
        }`,
      } as Response;
    }
    await fileServed;
    return { ok: true, arrayBuffer: async () => fontBuffer() } as Response;
  });
};

const pick = (fontFamily: ExcalidrawTextElement["fontFamily"]) =>
  act(() => {
    h.app.actionManager.executeAction(actionChangeFontFamily, "ui", {
      currentItemFontFamily: fontFamily,
      currentHoveredFontFamily: null,
    });
  });

const texts = () =>
  h.elements.filter(
    (element) => element.type === "text" && !element.isDeleted,
  ) as ExcalidrawTextElement[];

const expectText = (
  fontFamily: ExcalidrawTextElement["fontFamily"],
  lineHeight: number,
) => {
  const [text] = texts();
  expect(text.fontFamily).toBe(fontFamily);
  expect(text.lineHeight).toBe(lineHeight);
  expect(text.height).toBeCloseTo(FONT_SIZE * lineHeight);
};

const addSelectedText = () => {
  const text = API.createElement({
    type: "text",
    text: "Library font",
    fontSize: FONT_SIZE,
    fontFamily: FONT_FAMILY.Excalifont,
    height: FONT_SIZE * FALLBACK_LINE_HEIGHT,
  });
  API.updateScene({ elements: [text], captureUpdate: "NEVER" });
  API.setSelectedElements([text]);
};

/** lets a commit, and a load whose requests are answered, finish */
const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 50)));

const setPickerOpen = async (open: boolean) => {
  act(() => h.setState({ openPopup: open ? "fontFamily" : null }));
  await settle();
};

const pickInPicker = async () => {
  await setPickerOpen(true);
  act(() => screen.getByTestId(`font-picker-item-${family}`).click());
  await settle();
};

const setCurrentFont = () =>
  API.setAppState({
    currentItemFontFamily: family,
    currentItemFontSize: FONT_SIZE,
  });

const paste = async (text: string) => {
  act(() => {
    document.dispatchEvent(createPasteEvent({ types: { "text/plain": text } }));
  });
  await waitFor(() => expect(texts()).toHaveLength(1));
  await settle();
};

const addRectangle = async () => {
  API.updateScene({
    elements: [
      ...h.elements,
      API.createElement({ type: "rectangle", x: 500, y: 500 }),
    ],
    captureUpdate: "IMMEDIATELY",
  });
  await settle();
};
const rectangles = () =>
  h.elements.filter(
    ({ type, isDeleted }) => type === "rectangle" && !isDeleted,
  );

const undo = () => act(() => h.app.actionManager.executeAction(undoAction()));
const redo = () => act(() => h.app.actionManager.executeAction(redoAction()));
const undoAction = () => createUndoAction(h.history);
const redoAction = () => createRedoAction(h.history);

describe("line height of a Google font", () => {
  beforeAll(async () => {
    fontLineHeight = (await getWoff2FontMetrics(fontBuffer())).lineHeight;
    // else the tests below prove nothing
    expect(fontLineHeight).not.toBeCloseTo(FALLBACK_LINE_HEIGHT);
  });

  beforeEach(async () => {
    unmountComponent();
    mouse.reset();
    family = toGoogleFontFamily(`Test Family ${++familyCount}`);
    mockFontFaceSet();
    mockGoogleFonts();
    // jsdom has neither; a paste and the font picker need them
    document.elementFromPoint = () => GlobalTestState.canvas;
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    await render(
      <Excalidraw
        compressImageFile={async (file) => file}
        autoFocus={true}
        handleKeyboardGlobally={true}
        googleFonts={{
          libraryFonts: [
            {
              family: family.replace("google:", ""),
              weights: [400],
              enabled: true,
            },
          ],
          canApplyGoogleFonts: true,
          addToLibrary: "available",
        }}
      />,
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("is set after a pick of a font that has no faces yet", async () => {
    addSelectedText();
    serveFontFile();

    pick(family);

    await waitFor(() => expectText(family, fontLineHeight));
  });

  it("is set after a pick while the picker's hover still loads the font", async () => {
    addSelectedText();
    const hover = h.app.fonts.loadFontFamily(family, "Test Family");

    pick(family);
    serveFontFile();
    await hover;

    await waitFor(() => expectText(family, fontLineHeight));
  });

  it("is set when the faces are loaded but the font file isn't read yet", async () => {
    addSelectedText();
    void h.app.fonts.loadFontFamily(family, "Library font");
    const { fonts } = document;
    await waitFor(() => {
      expect(Fonts.registered.has(family)).toBe(true);
      expect(Fonts.registered.get(family)!.fontFaces[0].fontFace.status).toBe(
        "loaded",
      );
    });
    expect(fonts.check(`10px ${family.replace("google:", "")}`)).toBe(true);
    expect(getLineHeight(family)).toBe(FALLBACK_LINE_HEIGHT);

    pick(family);
    expectText(family, FALLBACK_LINE_HEIGHT);
    serveFontFile();

    await waitFor(() => expectText(family, fontLineHeight));
  });

  it.each(["before", "after"])(
    "is one undo step with a pick in the picker, undone %s the font loads",
    async (when) => {
      addSelectedText();
      await addRectangle();
      await pickInPicker();
      expectText(family, FALLBACK_LINE_HEIGHT);

      if (when === "after") {
        serveFontFile();
        await waitFor(() => expectText(family, fontLineHeight));
      }
      undo();
      expectText(FONT_FAMILY.Excalifont, FALLBACK_LINE_HEIGHT);
      expect(rectangles()).toHaveLength(1);

      if (when === "after") {
        redo();
        expectText(family, fontLineHeight);
        undo();
      } else {
        serveFontFile();
        await settle();
        expectText(FONT_FAMILY.Excalifont, FALLBACK_LINE_HEIGHT);
      }
      undo();
      expect(rectangles()).toHaveLength(0);
    },
  );

  it("stays when the picker was open during the load", async () => {
    addSelectedText();
    pick(family);
    await setPickerOpen(true);
    serveFontFile();
    await waitFor(() => expectText(family, fontLineHeight));

    await setPickerOpen(false);

    expectText(family, fontLineHeight);
  });

  it("is set for a text with only characters that the font lacks", async () => {
    addSelectedText();
    vi.spyOn(document.fonts, "load").mockImplementation(async () => []);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    serveFontFile();

    pick(family);

    await waitFor(() => expectText(family, fontLineHeight));
  });

  it("keeps the font and its undo step when the font file fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    addSelectedText();
    failFontFile();

    pick(family);
    await settle();
    expectText(family, FALLBACK_LINE_HEIGHT);

    undo();
    expectText(FONT_FAMILY.Excalifont, FALLBACK_LINE_HEIGHT);
  });

  it("is set for a label, which stays in the center of its shape", async () => {
    const [container, label] = API.createTextContainer();
    Object.assign(label, { verticalAlign: "middle" });
    API.updateScene({ elements: [container, label], captureUpdate: "NEVER" });
    API.setSelectedElements([container]);
    serveFontFile();

    pick(family);
    await waitFor(() => expect(texts()[0].lineHeight).toBe(fontLineHeight));

    const [text] = texts();
    const shape = h.app.scene.getContainerElement(text)!;
    expect(text.y + text.height / 2).toBeCloseTo(shape.y + shape.height / 2);
  });

  it("does not change a text that got another font meanwhile", async () => {
    addSelectedText();
    pick(family);
    pick(FONT_FAMILY.Excalifont);

    serveFontFile();
    await waitFor(() => expect(getLineHeight(family)).toBe(fontLineHeight));
    await act(async () => {});

    expectText(FONT_FAMILY.Excalifont, FALLBACK_LINE_HEIGHT);
  });

  it.each(["before", "after"])(
    "is one undo step with a new text, submitted %s the font loads",
    async (when) => {
      setCurrentFont();
      Keyboard.keyPress(KEYS.T);
      mouse.clickAt(100, 100);
      const editor = await getTextEditor();
      updateTextEditor(editor, "Typed");
      expect(texts()[0].lineHeight).toBe(FALLBACK_LINE_HEIGHT);

      if (when === "after") {
        serveFontFile();
        await waitFor(() => expectText(family, fontLineHeight));
      }
      Keyboard.exitTextEditor(editor);
      await settle();
      serveFontFile();
      await waitFor(() => expectText(family, fontLineHeight));

      undo();
      expect(texts()).toHaveLength(0);
      redo();
      expectText(family, fontLineHeight);
    },
  );

  it.each(["before", "after"])(
    "is one undo step with a pasted text, undone %s the font loads",
    async (when) => {
      setCurrentFont();
      await addRectangle();
      await paste("Pasted");

      if (when === "after") {
        serveFontFile();
        await waitFor(() => expectText(family, fontLineHeight));
      }
      undo();

      expect(texts()).toHaveLength(0);
      expect(rectangles()).toHaveLength(1);
    },
  );

  it("leaves a drag before the end of the load its own undo step", async () => {
    setCurrentFont();
    await paste("Pasted");
    const { x, y, width, height } = texts()[0];
    const [centerX, centerY] = [x + width / 2, y + height / 2];

    mouse.downAt(centerX, centerY);
    mouse.moveTo(centerX + 50, centerY);
    serveFontFile();
    await waitFor(() => expect(texts()[0].lineHeight).toBe(fontLineHeight));
    mouse.moveTo(centerX + 100, centerY);
    mouse.upAt(centerX + 100, centerY);
    await settle();
    expect(texts()[0].x).toBeCloseTo(x + 100);

    undo();
    expect(texts()[0].x).toBeCloseTo(x);
    expectText(family, fontLineHeight);
    undo();
    expect(texts()).toHaveLength(0);
  });

  it("is set for a paste that is split during the load", async () => {
    setCurrentFont();
    await paste("one\ntwo");
    act(() => (h.state.toast as any).action.onClick());
    await settle();
    expect(texts()).toHaveLength(2);

    serveFontFile();

    await waitFor(() =>
      expect(texts().map(({ lineHeight }) => lineHeight)).toEqual([
        fontLineHeight,
        fontLineHeight,
      ]),
    );
  });
});
