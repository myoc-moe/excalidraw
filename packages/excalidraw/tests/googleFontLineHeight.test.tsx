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

import { API } from "./helpers/api";
import { Keyboard, Pointer } from "./helpers/ui";
import {
  act,
  GlobalTestState,
  render,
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
  const fileServed = new Promise<void>((resolve) => {
    serveFontFile = resolve;
  });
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
    // jsdom has none; a paste needs it
    document.elementFromPoint = () => GlobalTestState.canvas;
    await render(
      <Excalidraw
        compressImageFile={async (file) => file}
        autoFocus={true}
        handleKeyboardGlobally={true}
      />,
    );
  });

  afterEach(() => {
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

  it("is one undo step with the font", async () => {
    addSelectedText();
    serveFontFile();
    pick(family);
    await waitFor(() => expectText(family, fontLineHeight));

    undo();
    expectText(FONT_FAMILY.Excalifont, FALLBACK_LINE_HEIGHT);

    redo();
    expectText(family, fontLineHeight);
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

  it("is set for a new text, while it is edited", async () => {
    API.setAppState({
      currentItemFontFamily: family,
      currentItemFontSize: FONT_SIZE,
    });

    Keyboard.keyPress(KEYS.T);
    mouse.clickAt(100, 100);
    expect(texts()[0].lineHeight).toBe(FALLBACK_LINE_HEIGHT);
    serveFontFile();

    await waitFor(() => expectText(family, fontLineHeight));
    // an edited text is captured on submit
    expect(h.history.undoStack.length).toBe(0);
  });

  it("is one undo step with a pasted text", async () => {
    API.setAppState({
      currentItemFontFamily: family,
      currentItemFontSize: FONT_SIZE,
    });

    act(() => {
      document.dispatchEvent(
        createPasteEvent({ types: { "text/plain": "Pasted" } }),
      );
    });
    await waitFor(() => expect(texts()).toHaveLength(1));
    serveFontFile();
    await waitFor(() => expectText(family, fontLineHeight));

    undo();
    expect(texts()).toHaveLength(0);

    redo();
    expectText(family, fontLineHeight);
  });
});
