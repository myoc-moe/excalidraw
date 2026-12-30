import React from "react";
import { vi } from "vitest";

import { toGoogleFontFamily } from "@excalidraw/common";

import { Excalidraw } from "../index";
import { loadGoogleFontFaces } from "../fonts/googleFonts";

import { API } from "./helpers/api";
import { render, unmountComponent, waitFor } from "./test-utils";

import type { GoogleFontsConfig } from "../types";

const GOOGLE_CSS_URL = "https://fonts.googleapis.com/css2";
const RELAY_CSS_URL = "https://relay.example.com/css2";
const OTHER_RELAY_CSS_URL = "https://other-relay.example.com/css2";

const relay = () => [RELAY_CSS_URL];
const otherRelay = () => [OTHER_RELAY_CSS_URL];

const googleFonts = (
  fontCssUrls: GoogleFontsConfig["fontCssUrls"],
): GoogleFontsConfig => ({
  libraryFonts: [],
  canApplyGoogleFonts: false,
  addToLibrary: "unavailable",
  fontCssUrls,
});

/** The CSS source that the next font load uses. */
const nextFontSource = async () =>
  (await loadGoogleFontFaces("google:Source Test")).source;

/** An editor mounts only after its language has loaded. */
const waitForEditors = (count: number) =>
  waitFor(() =>
    expect(document.querySelectorAll("canvas.static")).toHaveLength(count),
  );

const Editors = ({
  canvas = googleFonts(relay),
  overlay,
}: {
  canvas?: GoogleFontsConfig;
  /** the props of an editor over the canvas; absent: no such editor */
  overlay?: { googleFonts?: GoogleFontsConfig };
}) => (
  <>
    <Excalidraw key="canvas" googleFonts={canvas} />
    {overlay && <Excalidraw key="overlay" {...overlay} />}
  </>
);

describe("Google font sources of several editors", () => {
  beforeEach(() => {
    unmountComponent();
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        ({
          ok: true,
          text: async () =>
            `@font-face { font-family: 'Source Test'; src: url(https://fonts.gstatic.com/s/a.woff2) format('woff2'); }`,
        } as Response),
    );
  });

  afterEach(() => {
    unmountComponent();
    vi.restoreAllMocks();
  });

  it("loads the first fonts of the scene from the sources", async () => {
    const fonts = document.fonts as any;
    fonts.delete ??= vi.fn();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    await render(
      <Excalidraw
        googleFonts={googleFonts(relay)}
        initialData={{
          elements: [
            API.createElement({
              type: "text",
              text: "A",
              fontFamily: toGoogleFontFamily("Scene Font"),
            }),
          ],
        }}
      />,
    );
    const cssRequests = () =>
      vi
        .mocked(globalThis.fetch)
        .mock.calls.map(([url]) => new URL(String(url), "http://localhost"))
        .filter(({ pathname }) => pathname === "/css2");
    await waitFor(() => expect(cssRequests()).not.toHaveLength(0));
    expect(new Set(cssRequests().map(({ origin }) => origin))).toEqual(
      new Set([new URL(RELAY_CSS_URL).origin]),
    );
  });

  it("keeps the sources of an editor while one without sources opens and closes", async () => {
    const { rerender } = await render(<Editors />);
    expect(await nextFontSource()).toBe(RELAY_CSS_URL);

    rerender(<Editors overlay={{}} />);
    await waitForEditors(2);
    expect(await nextFontSource()).toBe(RELAY_CSS_URL);

    rerender(<Editors />);
    await waitForEditors(1);
    expect(await nextFontSource()).toBe(RELAY_CSS_URL);
  });

  it("keeps the sources of an editor after one with the same function closes", async () => {
    const { rerender } = await render(
      <Editors overlay={{ googleFonts: googleFonts(relay) }} />,
    );
    await waitForEditors(2);
    rerender(<Editors />);
    await waitForEditors(1);
    expect(await nextFontSource()).toBe(RELAY_CSS_URL);
  });

  it("uses the sources of the last opened editor, then those of the one below", async () => {
    const { rerender } = await render(<Editors />);
    rerender(<Editors overlay={{ googleFonts: googleFonts(otherRelay) }} />);
    await waitForEditors(2);
    expect(await nextFontSource()).toBe(OTHER_RELAY_CSS_URL);

    rerender(<Editors />);
    await waitForEditors(1);
    expect(await nextFontSource()).toBe(RELAY_CSS_URL);
  });

  it("follows a changed function", async () => {
    const { rerender } = await render(<Editors />);
    rerender(<Editors canvas={googleFonts(otherRelay)} />);
    expect(await nextFontSource()).toBe(OTHER_RELAY_CSS_URL);

    rerender(<Editors canvas={googleFonts(undefined)} />);
    expect(await nextFontSource()).toBe(GOOGLE_CSS_URL);
  });

  it("restores the default after the last editor closes, in strict mode too", async () => {
    const { unmount } = await render(
      <React.StrictMode>
        <Editors overlay={{ googleFonts: googleFonts(otherRelay) }} />
      </React.StrictMode>,
    );
    await waitForEditors(2);
    expect(await nextFontSource()).toBe(OTHER_RELAY_CSS_URL);

    unmount();
    expect(await nextFontSource()).toBe(GOOGLE_CSS_URL);
  });
});
