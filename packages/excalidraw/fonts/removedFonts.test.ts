import { FONT_FAMILY, getFontString } from "@excalidraw/common";
import { vi } from "vitest";

import type {
  ExcalidrawTextElement,
  NonDeleted,
} from "@excalidraw/element/types";

import { restoreElements } from "../data/restore";
import { exportScene } from "../scene/export";
import { API } from "../tests/helpers/api";

import { Fonts } from "./Fonts";

// MyOC: Cascadia Code and Liberation Sans are not shipped, because of their
// licenses. Old elements that use them must still restore and render.
const REMOVED_FONTS = [
  { family: FONT_FAMILY.Cascadia, name: "Cascadia", fallback: "monospace" },
  {
    family: FONT_FAMILY["Liberation Sans"],
    name: "Liberation Sans",
    fallback: "sans-serif",
  },
];

describe("removed fonts", () => {
  it("MyOC regression: registers no Cascadia or Liberation Sans faces", () => {
    for (const { family } of REMOVED_FONTS) {
      expect(Fonts.registered.get(family)?.fontFaces).toEqual([]);
    }

    for (const { fontFaces } of Fonts.registered.values()) {
      for (const fontFace of fontFaces) {
        expect(fontFace.fontFace.family).not.toMatch(/cascadia|liberation/i);
        expect(String(fontFace.urls)).not.toMatch(/cascadia|liberation/i);
      }
    }
  });

  it("MyOC regression: restores and renders old Cascadia and Liberation Sans text with the generic fallback", async () => {
    const consoleError = vi
      .spyOn(console, "error")
      .mockImplementation(() => {});

    const stored = REMOVED_FONTS.map(({ family, name }, index) =>
      API.createElement({
        type: "text",
        id: `text-${index}`,
        text: name,
        fontFamily: family,
        x: 0,
        y: index * 50,
      }),
    );

    const restored = restoreElements(
      stored,
      null,
    ) as NonDeleted<ExcalidrawTextElement>[];

    REMOVED_FONTS.forEach(({ family, name, fallback }, index) => {
      const element = restored[index];
      expect(element.fontFamily).toBe(family);
      expect(element.width).toBeGreaterThan(0);
      expect(getFontString(element)).toBe(
        `${element.fontSize}px ${name}, ${fallback}, Segoe UI Emoji`,
      );
    });

    const svg = await exportScene({
      type: "svg",
      data: { elements: restored, appState: {}, files: {} },
      config: { canvasBackgroundColor: false },
    });

    const fontFamilies = Array.from(svg.querySelectorAll("text")).map((node) =>
      node.getAttribute("font-family"),
    );
    expect(fontFamilies).toContain("Cascadia, monospace, Segoe UI Emoji");
    expect(fontFamilies).toContain(
      "Liberation Sans, sans-serif, Segoe UI Emoji",
    );
    expect(svg.innerHTML).not.toMatch(/@font-face[^}]*(cascadia|liberation)/i);

    await expect(
      exportScene({
        type: "canvas",
        data: { elements: restored, appState: {}, files: {} },
        config: {},
      }),
    ).resolves.toBeTruthy();

    expect(consoleError).not.toHaveBeenCalled();
    consoleError.mockRestore();
  });
});
