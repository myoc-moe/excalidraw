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

import { createRedoAction, createUndoAction } from "../actions/actionHistory";
import { createPasteEvent } from "../clipboard";
import { Excalidraw } from "../index";
import { getWoff2FontMetrics } from "../subset/subset-main";

import { getTextEditor, updateTextEditor } from "./queries/dom";
import { API } from "./helpers/api";
import { Keyboard, Pointer } from "./helpers/ui";
import {
  act,
  fireEvent,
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

const addSelectedText = (
  props?: Partial<Pick<ExcalidrawTextElement, "lineHeight" | "height">>,
) => {
  const text = API.createElement({
    type: "text",
    text: "Library font",
    fontSize: FONT_SIZE,
    fontFamily: FONT_FAMILY.Excalifont,
    height: FONT_SIZE * FALLBACK_LINE_HEIGHT,
  });
  Object.assign(text, props);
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

const getPickerItem = (fontFamily: ExcalidrawTextElement["fontFamily"]) =>
  screen.getByTestId(`font-picker-item-${fontFamily}`);

const hover = async (fontFamily: ExcalidrawTextElement["fontFamily"]) => {
  fireEvent.mouseMove(getPickerItem(fontFamily));
  await settle();
};

/** as with a tap, which has no hover that loads the font before */
const pick = async (fontFamily: ExcalidrawTextElement["fontFamily"]) => {
  await setPickerOpen(true);
  act(() => getPickerItem(fontFamily).click());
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

  it("is set by a pick of a font that has no faces yet", async () => {
    addSelectedText();
    serveFontFile();

    await pick(family);

    expectText(family, fontLineHeight);
    expect(h.state.openPopup).toBe(null);
  });

  it("is set by a pick while the picker's hover still loads the font", async () => {
    addSelectedText();
    await setPickerOpen(true);
    await hover(family);
    // the faces are loaded, but the font file isn't read yet
    expect(document.fonts.check(`10px ${family.replace("google:", "")}`)).toBe(
      true,
    );
    expect(getLineHeight(family)).toBe(FALLBACK_LINE_HEIGHT);

    act(() => getPickerItem(family).click());
    await settle();
    // the picker stays open until the pick is applied
    expect(h.state.openPopup).toBe("fontFamily");
    serveFontFile();
    await settle();

    expectText(family, fontLineHeight);
    expect(h.state.openPopup).toBe(null);
  });

  it("is one undo step with the font", async () => {
    addSelectedText();
    await addRectangle();
    await pick(family);
    serveFontFile();
    await settle();
    expectText(family, fontLineHeight);

    undo();
    expectText(FONT_FAMILY.Excalifont, FALLBACK_LINE_HEIGHT);
    expect(rectangles()).toHaveLength(1);

    redo();
    expectText(family, fontLineHeight);

    undo();
    undo();
    expect(rectangles()).toHaveLength(0);
  });

  it("is set by a pick when the picker is closed before the font loads", async () => {
    addSelectedText();
    await pick(family);
    await setPickerOpen(false);
    expectText(FONT_FAMILY.Excalifont, FALLBACK_LINE_HEIGHT);

    serveFontFile();
    await settle();

    expectText(family, fontLineHeight);
  });

  it("does not apply a pick after a later one", async () => {
    addSelectedText();
    await pick(family);
    act(() => getPickerItem(FONT_FAMILY.Nunito).click());
    await settle();

    serveFontFile();
    await settle();

    expect(getLineHeight(family)).toBe(fontLineHeight);
    expectText(FONT_FAMILY.Nunito, FALLBACK_LINE_HEIGHT);
  });

  it("does not apply a pick to a text that is selected later", async () => {
    addSelectedText();
    await pick(family);
    const other = API.createElement({ type: "text", text: "Other" });
    API.updateScene({ elements: [...h.elements, other] });
    API.setSelectedElements([other]);

    serveFontFile();
    await settle();

    expect(texts().map(({ fontFamily }) => fontFamily)).not.toContain(family);
  });

  it("does not change with a hover, also not back to the font's own", async () => {
    addSelectedText({
      lineHeight: 1.5 as ExcalidrawTextElement["lineHeight"],
      height: FONT_SIZE * 1.5,
    });
    await setPickerOpen(true);

    await hover(FONT_FAMILY.Nunito);
    await hover(FONT_FAMILY.Excalifont);
    await setPickerOpen(false);

    expectText(FONT_FAMILY.Excalifont, 1.5);
  });

  it("is set for a text with only characters that the font lacks", async () => {
    addSelectedText();
    vi.spyOn(document.fonts, "load").mockImplementation(async () => []);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    serveFontFile();

    await pick(family);

    expectText(family, fontLineHeight);
  });

  it("does not hold up a pick when the font file fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    addSelectedText();
    failFontFile();

    await pick(family);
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

    await pick(family);

    const [text] = texts();
    expect(text.lineHeight).toBe(fontLineHeight);
    const shape = h.app.scene.getContainerElement(text)!;
    expect(text.y + text.height / 2).toBeCloseTo(shape.y + shape.height / 2);
  });

  it.each(["before", "after"])(
    "is set for a new text that is submitted %s the font loads",
    async (when) => {
      setCurrentFont();
      Keyboard.keyPress(KEYS.T);
      mouse.clickAt(100, 100);
      const editor = await getTextEditor();
      updateTextEditor(editor, "Typed");
      expect(texts()[0].lineHeight).toBe(FALLBACK_LINE_HEIGHT);

      if (when === "after") {
        serveFontFile();
        await settle();
        expectText(family, fontLineHeight);
      }
      Keyboard.exitTextEditor(editor);
      await settle();
      serveFontFile();
      await settle();
      expectText(family, fontLineHeight);

      if (when === "before") {
        // submitted with the line height of the default font: a step more
        undo();
        expectText(family, FALLBACK_LINE_HEIGHT);
      }
      undo();
      expect(texts()).toHaveLength(0);
    },
  );

  it("is one undo step with a pasted text, which waits for the font", async () => {
    setCurrentFont();
    await paste("one\ntwo");
    expect(texts()).toHaveLength(0);

    serveFontFile();
    await settle();
    expect(texts()[0].lineHeight).toBe(fontLineHeight);

    undo();
    expect(texts()).toHaveLength(0);
  });

  it("does not hold up a paste for long", async () => {
    setCurrentFont();
    await paste("Pasted");

    await waitFor(() => expectText(family, FALLBACK_LINE_HEIGHT), {
      timeout: 3000,
    });
    serveFontFile();
    await settle();

    expectText(family, fontLineHeight);
  });
});
