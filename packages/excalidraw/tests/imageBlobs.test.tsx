import React from "react";
import { vi } from "vitest";

import { MIME_TYPES } from "@excalidraw/common";
import {
  getBinaryFileBlob,
  getReadableFiles,
  updateImageCache,
} from "@excalidraw/element";

import type { FileId } from "@excalidraw/element/types";

import {
  copyToClipboard,
  createPasteEvent,
  getPendingCopy,
} from "../clipboard";
import { actionCopy, actionCut, actionPaste } from "../actions/actionClipboard";
import { readCopiedImageHTML } from "../clipboardHTML";
import * as imageData from "../data/image";
import { serializeAsJSON } from "../data/json";
import { Excalidraw } from "../index";
import { exportScene } from "../scene/export";

import {
  act,
  createEvent,
  fireEvent,
  GlobalTestState,
  render,
  unmountComponent,
  waitFor,
} from "./test-utils";
import { getLiveObjectURLs } from "./helpers/polyfills";
import { API } from "./helpers/api";

import type {
  BinaryFileData,
  BinaryFiles,
  DataURL,
  ExcalidrawProps,
} from "../types";

const { h } = window;

// all byte values, after a UTF-8 byte order mark
const BYTES = new Uint8Array([
  0xef,
  0xbb,
  0xbf,
  ...Array.from({ length: 256 }, (_, index) => index),
]);
const BASE64 = btoa(String.fromCharCode(...BYTES));
// no `width` and `height`: a browser draws it in the wrong size
const RAW_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 20"><rect width="5" height="5"/></svg>`;

const A = "file-a" as FileId;
const B = "file-b" as FileId;

const blobFile = (
  id: FileId,
  mimeType: BinaryFileData["mimeType"] = MIME_TYPES.png,
  data: BlobPart = BYTES,
): BinaryFileData => ({
  id,
  mimeType,
  fileName: `${id}.png`,
  created: 1,
  blob: new Blob([data], { type: mimeType }),
});

const image = (fileId: FileId, x = 0) =>
  API.createElement({
    type: "image",
    id: `image-${fileId}`,
    fileId,
    x,
    width: 100,
    height: 100,
    status: "saved",
  });

const bytesOf = async (file: BinaryFileData) =>
  Array.from(new Uint8Array(await getBinaryFileBlob(file).arrayBuffer()));

describe("MyOC regression: image files are kept as Blobs", () => {
  let sources: string[] = [];

  const stubImage = (event: "onload" | "onerror") => {
    sources = [];
    vi.unstubAllGlobals();
    vi.stubGlobal(
      "Image",
      class extends Image {
        constructor() {
          super();
          // jsdom's constructor does not return an instance of this class
          Object.defineProperty(this, "src", {
            set: (value: string) => {
              sources.push(value);
              queueMicrotask(() => this[event]?.({} as Event & string));
            },
          });
        }
      },
    );
  };

  beforeEach(async () => {
    stubImage("onload");
    await render(<Excalidraw autoFocus handleKeyboardGlobally />);
    sources = [];
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    unmountComponent();
  });

  it("keeps a Blob for a file that comes in as a Blob or as a data URL", async () => {
    const { blob, ...metadata } = blobFile(B);
    act(() => {
      h.app.api.addFiles([
        blobFile(A),
        {
          ...metadata,
          dataURL: `data:image/png;base64,${BASE64}` as DataURL,
        },
      ]);
    });

    const files = h.app.api.getFiles();
    for (const id of [A, B]) {
      expect(files[id].dataURL).toBeUndefined();
      expect(files[id].blob!.type).toBe(MIME_TYPES.png);
      expect(await bytesOf(files[id])).toEqual(Array.from(BYTES));
    }
  });

  it("adds the other files when one data URL is not valid", () => {
    const { blob, ...metadata } = blobFile(A);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    act(() => {
      h.app.api.addFiles([
        { ...metadata, dataURL: "broken" as DataURL },
        blobFile(B),
      ]);
    });
    error.mockRestore();
    expect(h.app.api.getFiles()[A].dataURL).toBe("broken");
    expect(h.app.api.getFiles()[B].blob).toBeInstanceOf(Blob);
  });

  it.each(["onload", "onerror"] as const)(
    "shows an image from an object URL and revokes it (%s)",
    async (event) => {
      stubImage(event);
      API.setElements([image(A)]);
      act(() => h.app.api.addFiles([blobFile(A)]));

      await waitFor(() => expect(sources).toHaveLength(1));
      expect(sources[0]).toMatch(/^blob:/);
      await waitFor(() => expect(getLiveObjectURLs()).toEqual([]));
    },
  );

  it("asks the host for the bytes when an image does not load", async () => {
    const rereadFile = vi.fn(async () => null);
    await render(<Excalidraw rereadFile={rereadFile} />);
    stubImage("onerror");
    API.setElements([image(A)]);
    act(() => h.app.api.addFiles([blobFile(A)]));

    await waitFor(() =>
      expect(rereadFile).toHaveBeenCalledWith(
        expect.objectContaining({ id: A }),
      ),
    );
  });

  it("shows a normalised SVG from a data URL and keeps the original bytes", async () => {
    API.setElements([image(A)]);
    act(() => h.app.api.addFiles([blobFile(A, MIME_TYPES.svg, RAW_SVG)]));

    // Chromium taints the canvas for some SVGs from an object URL
    await waitFor(() => expect(sources).toHaveLength(1));
    expect(sources[0]).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(atob(sources[0].split(",")[1])).toContain('width="10"');

    expect(await h.app.api.getFiles()[A].blob!.text()).toBe(RAW_SVG);
  });

  it("puts the bytes of every image in the copy event before it ends", () => {
    const files: BinaryFiles = {
      [A]: blobFile(A),
      [B]: blobFile(B, MIME_TYPES.svg, RAW_SVG),
    };
    const event = createPasteEvent({ types: {} });

    // not awaited: a browser drops what is set after the event
    copyToClipboard([image(A), image(B, 200)], files, event);

    for (const type of [MIME_TYPES.text, MIME_TYPES.excalidrawClipboard]) {
      const copied = JSON.parse(event.clipboardData!.getData(type)).files;
      expect(copied[A]).toEqual({
        id: A,
        mimeType: MIME_TYPES.png,
        fileName: "file-a.png",
        created: 1,
        dataURL: `data:image/png;base64,${BASE64}`,
      });
      expect(atob(copied[B].dataURL.split(",")[1])).toBe(RAW_SVG);
    }
    expect(getLiveObjectURLs()).toEqual([]);
  });

  it("writes the bytes in scene JSON", () => {
    const { files } = JSON.parse(
      serializeAsJSON([image(A)], {}, { [A]: blobFile(A) }, "local"),
    );
    expect(files[A].dataURL).toBe(`data:image/png;base64,${BASE64}`);
    expect(files[A].blob).toBeUndefined();
  });

  it("writes data URLs in an SVG export, and never an object URL", async () => {
    const svg = await exportScene({
      type: "svg",
      data: {
        elements: [image(A), image(B, 200)],
        files: {
          [A]: blobFile(A),
          [B]: blobFile(B, MIME_TYPES.svg, RAW_SVG),
        },
      },
    });
    const hrefs = Array.from(
      svg.querySelectorAll("image"),
      (node) => node.getAttribute("href")!,
    );
    expect(hrefs).toHaveLength(2);
    expect(hrefs).toContain(`data:image/png;base64,${BASE64}`);
    const drawnSVG = hrefs.find((href) => href.includes("svg+xml"))!;
    expect(atob(drawnSVG.split(",")[1])).toContain('width="10"');
    expect(svg.outerHTML).not.toContain("blob:");
  });

  it("normalises an SVG export file that has only a data URL", async () => {
    const { blob, ...metadata } = blobFile(A, MIME_TYPES.svg);
    const dataURL = `data:image/svg+xml;base64,${btoa(RAW_SVG)}` as DataURL;
    const svg = await exportScene({
      type: "svg",
      data: {
        elements: [image(A)],
        files: { [A]: { ...metadata, dataURL } },
      },
    });
    const href = svg.querySelector("image")!.getAttribute("href")!;
    expect(atob(href.split(",")[1])).toContain('width="10"');
  });

  it("draws an SVG data URL that only the browser can parse", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { blob, ...metadata } = blobFile(A, MIME_TYPES.svg);
    // `%` is not escaped
    const dataURL = `data:image/svg+xml;utf8,<svg width="100%"/>` as DataURL;
    const file = { ...metadata, dataURL };

    API.setElements([image(A)]);
    act(() => h.app.api.addFiles([file]));
    await waitFor(() => expect(sources).toEqual([dataURL]));

    const svg = await exportScene({
      type: "svg",
      data: { elements: [image(A)], files: { [A]: file } },
      config: { embedScene: true },
    });
    expect(svg.querySelector("image")!.getAttribute("href")).toBe(dataURL);
    error.mockRestore();
  });

  it("rejects a PNG export when its metadata cannot be written", async () => {
    const encode = vi
      .spyOn(imageData, "encodePngMetadata")
      .mockRejectedValue(new Error("too large"));
    await expect(
      exportScene({
        type: "png",
        data: { elements: [image(A)], files: { [A]: blobFile(A) } },
        config: { embedScene: true },
      }),
    ).rejects.toThrow("too large");
    encode.mockRestore();
  });

  it.each(["png", "svg"] as const)(
    "rejects a %s export with the scene when a file cannot be read",
    async (type) => {
      const file = blobFile(A);
      const read = vi
        .spyOn(FileReader.prototype, "readAsDataURL")
        .mockImplementation(() => {
          throw new Error("unreadable");
        });
      await expect(
        exportScene({
          type,
          data: { elements: [image(A)], files: { [A]: file } },
          config: { embedScene: true },
        }),
      ).rejects.toThrow("unreadable");
      read.mockRestore();
    },
  );

  describe("keyboard copy", () => {
    type Item = Record<string, Promise<Blob>>;
    const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    /** the items that reached the system clipboard, in order */
    let written: string[] = [];
    let holdWrites: Promise<void> | null = null;
    let write: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      written = [];
      holdWrites = null;
      vi.stubGlobal(
        "ClipboardItem",
        class {
          constructor(public data: Item) {}
        },
      );
      // as Chromium does: a write lands when its own data is ready
      write = vi.fn(async ([{ data }]: { data: Item }[]) => {
        const text = await (await data[MIME_TYPES.text]).text();
        await holdWrites;
        written.push(text);
      });
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: { write },
      });
      // a paste goes in only with the pointer over the canvas
      Object.assign(document, {
        elementFromPoint: () => GlobalTestState.canvas,
      });
    });

    afterEach(() => {
      if (clipboard) {
        Object.defineProperty(navigator, "clipboard", clipboard);
      } else {
        Reflect.deleteProperty(navigator, "clipboard");
      }
    });

    const files = () => ({ [A]: blobFile(A), [B]: blobFile(B) });
    const pasteOldText = () =>
      document.dispatchEvent(
        createPasteEvent({ types: { [MIME_TYPES.text]: "old text" } }),
      );

    it("reads the images without a synchronous request", async () => {
      const send = vi.spyOn(XMLHttpRequest.prototype, "send");
      const copy = copyToClipboard([image(A), image(B, 200)], files());
      // started in the gesture, before the bytes are read
      expect(write).toHaveBeenCalledTimes(1);
      await copy;
      expect(JSON.parse(written[0]).files[B].dataURL).toBe(
        `data:image/png;base64,${BASE64}`,
      );
      expect(send).not.toHaveBeenCalled();
      send.mockRestore();
    });

    it("copies the elements as they are at the copy", async () => {
      const element = image(A);
      const copy = copyToClipboard([element, image(B, 200)], files());
      Object.assign(element, { x: 999 });
      await copy;
      expect(JSON.parse(written[0]).elements[0].x).toBe(0);
    });

    it("drops a copy when a newer one starts", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      const older = copyToClipboard([image(A), image(B, 200)], files());
      const newer = copyToClipboard([image(B), image(A, 300)], files());
      await Promise.all([older, newer]);
      expect(written).toHaveLength(1);
      expect(JSON.parse(written[0]).elements[0].fileId).toBe(B);
      expect(error).not.toHaveBeenCalled();
      error.mockRestore();
    });

    it("drops a photo that is still converted when a newer copy starts", async () => {
      let finishConversion = () => {};
      vi.stubGlobal(
        "createImageBitmap",
        () =>
          new Promise((resolve) => {
            finishConversion = () =>
              resolve({ width: 1, height: 1, close: () => {} });
          }),
      );
      const parts: Promise<unknown>[] = [];
      write.mockImplementationOnce(async ([{ data }]) => {
        parts.push(...(Object.values(data) as Promise<unknown>[]));
        await Promise.all(parts);
        written.push("photo");
      });
      const photo = copyToClipboard([image(A)], {
        [A]: blobFile(A, MIME_TYPES.jpg),
      });
      await parts[0];
      await copyToClipboard([image(A), image(B, 200)], files());
      finishConversion();
      await photo;
      expect(written).toHaveLength(1);
      expect(JSON.parse(written[0]).elements).toHaveLength(2);
    });

    it("pastes the new copy when the clipboard still has the old data", async () => {
      let release = () => {};
      holdWrites = new Promise((resolve) => (release = resolve));
      const copy = copyToClipboard([image(A), image(B, 200)], files());
      pasteOldText();
      await waitFor(() => expect(h.elements).toHaveLength(2));
      expect(h.elements.map(({ type }) => type)).toEqual(["image", "image"]);
      release();
      await copy;
      expect(getPendingCopy()).toBeNull();
    });

    describe("one image", () => {
      /** what a browser that takes no type of our own has on the clipboard */
      const copyOne = async (mimeType: BinaryFileData["mimeType"]) => {
        const types: Record<string, string> = {};
        write.mockImplementationOnce(async ([{ data }]) => {
          expect(Object.keys(data)).toEqual([MIME_TYPES.html, MIME_TYPES.png]);
          types[MIME_TYPES.html] = await (await data[MIME_TYPES.html]).text();
        });
        vi.stubGlobal("createImageBitmap", async () => ({
          width: 1,
          height: 1,
          close: () => {},
        }));
        await copyToClipboard([image(A)], { [A]: blobFile(A, mimeType) });
        return types;
      };

      it("keeps its original bytes in an image that other apps show", async () => {
        const { [MIME_TYPES.html]: html } = await copyOne(MIME_TYPES.jpg);
        const shown = new DOMParser()
          .parseFromString(html, MIME_TYPES.html)
          .querySelector("img")!;
        expect(shown.getAttribute("src")).toBe(
          `data:image/jpeg;base64,${BASE64}`,
        );
        document.dispatchEvent(
          createPasteEvent({ types: { [MIME_TYPES.html]: html } }),
        );
        await waitFor(() => expect(h.elements).toHaveLength(1));
        expect((h.elements[0] as any).fileId).toBe(A);
        expect(h.app.files[A].mimeType).toBe(MIME_TYPES.jpg);
        expect(await bytesOf(h.app.files[A])).toEqual(Array.from(BYTES));
      });

      it("keeps the bytes and the name of an image from a list of the host", async () => {
        const insert = vi.spyOn(h.app, "insertImages").mockResolvedValue(true);
        const contents = {
          elements: [],
          files: {
            [A]: { id: A, mimeType: MIME_TYPES.svg, fileName: "a.svg" },
          },
        };
        const img = document.createElement("img");
        img.setAttribute("src", `data:image/svg+xml;base64,${btoa(RAW_SVG)}`);
        img.setAttribute("data-myoc-copied-image", JSON.stringify(contents));
        document.dispatchEvent(
          createPasteEvent({ types: { [MIME_TYPES.html]: img.outerHTML } }),
        );
        await waitFor(() => expect(insert).toHaveBeenCalled());
        const [[pasted], , , , options] = insert.mock.calls[0] as any;
        expect(options).toMatchObject({ source: "paste", keepFiles: true });
        expect(pasted.name).toBe("a.svg");
        expect(await pasted.text()).toBe(RAW_SVG);
      });

      it("pastes all of a document that has a copied image in it", async () => {
        const { [MIME_TYPES.html]: html } = await copyOne(MIME_TYPES.jpg);
        const img = new DOMParser()
          .parseFromString(html, MIME_TYPES.html)
          .querySelector("img")!.outerHTML;
        expect(
          readCopiedImageHTML(`<meta charset="utf-8">${img}`),
        ).toBeTruthy();
        expect(
          readCopiedImageHTML(`<div><!--StartFragment-->${img}<br></div>`),
        ).toBeTruthy();
        for (const other of [
          `<p>Notes</p>${img}`,
          `${img}${img}`,
          `${img}<img src="https://example.com/a.png">`,
        ]) {
          expect(readCopiedImageHTML(other)).toBeNull();
        }
      });

      it("pastes a copied canvas image in view mode", async () => {
        const { [MIME_TYPES.html]: html } = await copyOne(MIME_TYPES.jpg);
        act(() => {
          h.setState({ viewModeEnabled: true });
        });
        document.dispatchEvent(
          createPasteEvent({ types: { [MIME_TYPES.html]: html } }),
        );
        await waitFor(() => expect(h.elements).toHaveLength(1));
        expect(h.state.viewModeEnabled).toBe(false);
      });

      it.each([
        ["a page address", "https://example.com/a.png", "{}"],
        ["no file", "data:image/png;base64,AA==", '{"elements":[],"files":{}}'],
        ["no list", "data:image/png;base64,AA==", '{"files":{"a":null}}'],
        ["broken text", "data:image/png;base64,AA==", "{"],
      ])("does not take the HTML of another page: %s", (_, src, contents) => {
        const img = document.createElement("img");
        img.setAttribute("src", src);
        img.setAttribute("data-myoc-copied-image", contents);
        expect(readCopiedImageHTML(img.outerHTML)).toBeNull();
      });
    });

    it("leaves the clipboard alone when nothing is selected", async () => {
      act(() => {
        h.app.actionManager.executeAction(actionCopy, "keyboard", null);
        h.app.actionManager.executeAction(actionCut, "keyboard", null);
      });
      const event = createEvent.copy(document);
      fireEvent(document, event);
      expect(event.defaultPrevented).toBe(false);
      expect(write).not.toHaveBeenCalled();
      expect(getPendingCopy()).toBeNull();
    });

    describe("the host knows the images of a copy", () => {
      const KEY = "key of the host";
      const known = (missing: FileId[] | null = []) => ({
        createKey: vi.fn(() => KEY),
        findMissing: vi.fn((key: string) =>
          key === KEY && missing ? Promise.resolve(missing) : (false as const),
        ),
        onPasted: vi.fn(),
      });
      /** the text and the HTML that a copy puts on the clipboard */
      const copyWithLabel = async (elements = [image(A), image(B, 200)]) => {
        const types: Record<string, string> = {};
        write.mockImplementationOnce(async ([{ data }]) => {
          for (const type of Object.keys(data)) {
            types[type] = await (await data[type]).text();
          }
        });
        await copyToClipboard(elements, files(), null, undefined, () => KEY);
        return types;
      };
      const renderWith = async (
        host: ReturnType<typeof known>,
        onError?: ExcalidrawProps["onError"],
      ) => {
        unmountComponent();
        await render(
          <Excalidraw
            autoFocus
            handleKeyboardGlobally
            knownImageCopies={host}
            onError={onError}
          />,
        );
      };

      it("labels a copy of several elements with images only", async () => {
        const types = await copyWithLabel();
        expect(JSON.parse(types[MIME_TYPES.text]).files[A].dataURL).toBe(
          `data:image/png;base64,${BASE64}`,
        );
        expect(types[MIME_TYPES.html]).toContain(KEY);
        expect(types[MIME_TYPES.html]).not.toContain(BASE64.slice(0, 20));
        expect(
          await copyWithLabel([
            API.createElement({ type: "rectangle" }) as any,
            API.createElement({ type: "ellipse" }) as any,
          ]),
        ).not.toHaveProperty([MIME_TYPES.html]);
      });

      it("pastes from the label, and never reads the text", async () => {
        const types = await copyWithLabel();
        const host = known();
        await renderWith(host);
        const event = createPasteEvent({ types });
        const getData = vi.spyOn(event.clipboardData!, "getData");
        document.dispatchEvent(event);
        await waitFor(() => expect(host.onPasted).toHaveBeenCalled());
        expect(host.onPasted).toHaveBeenCalledWith([A, B]);
        expect(getData.mock.calls.flat()).toEqual([MIME_TYPES.html]);
        expect(h.elements.map((element) => (element as any).fileId)).toEqual([
          A,
          B,
        ]);
        expect(h.app.files).toEqual({});
      });

      it("takes the bytes of a copy from another host", async () => {
        const types = await copyWithLabel();
        const host = known(null);
        await renderWith(host);
        document.dispatchEvent(createPasteEvent({ types }));
        await waitFor(() => expect(h.elements).toHaveLength(2));
        expect(Object.keys(h.app.files)).toEqual([A, B]);
        expect(host.onPasted).not.toHaveBeenCalled();
      });

      it("takes the bytes when the host has lost an image", async () => {
        const types = await copyWithLabel();
        const host = known([A]);
        await renderWith(host);
        Object.assign(navigator.clipboard, {
          read: async () => [
            {
              types: [MIME_TYPES.text, MIME_TYPES.html],
              getType: async (type: string) => new Blob([types[type]]),
            },
          ],
        });
        document.dispatchEvent(createPasteEvent({ types }));
        await waitFor(() => expect(h.elements).toHaveLength(2));
        expect(Object.keys(h.app.files)).toEqual([A, B]);
        expect(host.onPasted).not.toHaveBeenCalled();
      });

      it("pastes the other images when one is gone and the clipboard cannot be read", async () => {
        const types = await copyWithLabel();
        const onError = vi.fn();
        const host = known([A]);
        await renderWith(host, onError);
        Object.assign(navigator.clipboard, {
          read: async () => {
            throw new Error("NotAllowedError");
          },
        });
        document.dispatchEvent(createPasteEvent({ types }));
        await waitFor(() => expect(onError).toHaveBeenCalled());
        expect(onError.mock.calls[0][0].code).toBe("pasteReadFailed");
        await waitFor(() => expect(host.onPasted).toHaveBeenCalledWith([B]));
        expect(h.elements).toHaveLength(1);
      });

      it("reads a copy once that the clipboard does not have yet", async () => {
        const host = known();
        await renderWith(host);
        const read = vi.spyOn(Blob.prototype, "text");
        let release = () => {};
        holdWrites = new Promise((resolve) => (release = resolve));
        write.mockImplementationOnce(async () => {
          await holdWrites;
        });
        const copy = copyToClipboard(
          [image(A), image(B, 200)],
          files(),
          null,
          undefined,
          host.createKey,
        );
        pasteOldText();
        await waitFor(() => expect(h.elements).toHaveLength(2));
        expect(read).toHaveBeenCalledTimes(1);
        expect(Object.keys(h.app.files)).toEqual([A, B]);
        release();
        await copy;
        read.mockRestore();
      });

      it("takes the bytes for a paste from the menu when an image is gone", async () => {
        const types = await copyWithLabel();
        await renderWith(known([A]));
        const read = vi.fn(async () => [
          {
            types: [MIME_TYPES.text, MIME_TYPES.html],
            getType: async (type: string) => new Blob([types[type]]),
          },
        ]);
        Object.assign(navigator.clipboard, { read });
        await act(async () => {
          h.app.actionManager.executeAction(actionPaste);
        });
        await waitFor(() => expect(h.elements).toHaveLength(2));
        expect(Object.keys(h.app.files)).toEqual([A, B]);
      });

      it("reads only the label for a paste from the menu", async () => {
        const types = await copyWithLabel();
        const host = known();
        await renderWith(host);
        const getType = vi.fn(async (type: string) => new Blob([types[type]]));
        Object.assign(navigator.clipboard, {
          read: async () => [
            { types: [MIME_TYPES.text, MIME_TYPES.html], getType },
          ],
        });
        await act(async () => {
          h.app.actionManager.executeAction(actionPaste);
        });
        await waitFor(() => expect(host.onPasted).toHaveBeenCalled());
        expect(getType.mock.calls).toEqual([[MIME_TYPES.html]]);
        expect(h.elements).toHaveLength(2);
      });
    });

    // a Blob whose stored file was deleted, moved or replaced
    const deadBlobs = new WeakSet<Blob>();
    const deadFile = (id: FileId) => {
      const file = blobFile(id, undefined, "dead");
      deadBlobs.add(file.blob!);
      Object.defineProperty(file.blob, "slice", {
        value: () => ({
          arrayBuffer: () => Promise.reject(new Error("NotFoundError")),
        }),
      });
      return file;
    };
    beforeEach(() => {
      const read = FileReader.prototype.readAsDataURL;
      vi.spyOn(FileReader.prototype, "readAsDataURL").mockImplementation(
        function (this: FileReader, blob) {
          if (deadBlobs.has(blob)) {
            throw new Error("NotFoundError");
          }
          read.call(this, blob);
        },
      );
      vi.spyOn(console, "warn").mockImplementation(() => {});
    });
    afterEach(() => {
      vi.restoreAllMocks();
    });

    const freshBlob = async ({ mimeType }: BinaryFileData) =>
      new Blob([BYTES], { type: mimeType });

    it("asks the host for the bytes that it cannot read any more", async () => {
      const rereadFile = vi.fn(freshBlob);
      await copyToClipboard(
        [image(A), image(B, 200)],
        { [A]: deadFile(A), [B]: blobFile(B) },
        null,
        rereadFile,
      );
      expect(rereadFile.mock.calls.map(([{ id }]) => id)).toEqual([A]);
      const { files, elements } = JSON.parse(written[0]);
      expect(elements).toHaveLength(2);
      expect(files[A].dataURL).toBe(`data:image/png;base64,${BASE64}`);
    });

    it("leaves out an image when the bytes of the host cannot be read", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      await copyToClipboard(
        [image(A), image(B, 200)],
        { [A]: deadFile(A), [B]: blobFile(B) },
        null,
        async () => deadFile(A).blob!,
      );
      error.mockRestore();
      expect(Object.keys(JSON.parse(written[0]).files)).toEqual([B]);
    });

    it.each([
      ["the host has no bytes", async () => null],
      [
        "the host fails",
        async () => {
          throw new Error("offline");
        },
      ],
      ["there is no host callback", undefined],
    ])(
      "leaves out an image whose bytes are gone: %s",
      async (_, rereadFile) => {
        const error = vi.spyOn(console, "error").mockImplementation(() => {});
        await copyToClipboard(
          [image(A), image(B, 200)],
          { [A]: deadFile(A), [B]: blobFile(B) },
          null,
          rereadFile,
        );
        error.mockRestore();
        const { files, elements } = JSON.parse(written[0]);
        expect(elements.map(({ fileId }: any) => fileId)).toEqual([B]);
        expect(Object.keys(files)).toEqual([B]);
      },
    );

    it("rejects a copy with nothing left", async () => {
      const error = vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(
        copyToClipboard([image(A)], { [A]: deadFile(A) }, null),
      ).rejects.toThrow("Error copying to clipboard.");
      error.mockRestore();
      expect(written).toEqual([]);
    });

    it("reads in the background when a copy event cannot read a file", async () => {
      const send = vi
        .spyOn(XMLHttpRequest.prototype, "send")
        .mockImplementation(() => {
          throw new Error("NetworkError");
        });
      const event = createPasteEvent({ types: {} });
      await copyToClipboard(
        [image(A), image(B, 200)],
        { [A]: deadFile(A), [B]: blobFile(B) },
        event,
        freshBlob,
      );
      send.mockRestore();
      expect(event.clipboardData!.getData(MIME_TYPES.text)).toBe("");
      expect(Object.keys(JSON.parse(written[0]).files)).toEqual([A, B]);
    });

    it("gives a host export the elements and files that can be read", async () => {
      const elements = [image(A), image(B, 200), image("no-file" as FileId)];
      const files = { [A]: deadFile(A), [B]: blobFile(B) };
      const gone = await getReadableFiles(elements, files, async () => null);
      expect(gone.elements).toEqual([elements[1], elements[2]]);
      expect(Object.keys(gone.files)).toEqual([B]);

      const read = await getReadableFiles(elements, files, freshBlob);
      expect(read.elements).toEqual(elements);
      expect(await bytesOf(read.files[A])).toEqual(Array.from(BYTES));
      expect(read.files[B]).toBe(files[B]);
    });

    it.each([
      ["shows an image from the bytes of the host", freshBlob, 0],
      ["fails when the bytes are gone", async () => null, 1],
    ])(
      "asks the host again while an image loads: %s",
      async (_, rereadFile, errors) => {
        let loads = 0;
        const file = blobFile(A);
        const { erroredFiles, imageCache } = await updateImageCache({
          fileIds: [A],
          files: { [A]: file },
          imageCache: new Map(),
          rereadFile,
          // the first load fails, as from the URL of a file that was replaced
          createImage: () => {
            const element = {
              set src(_: string) {
                if (loads++ === 0) {
                  element.onerror?.("error");
                } else {
                  element.onload?.(new Event("load"));
                }
              },
            } as HTMLImageElement;
            return element;
          },
        });
        expect(erroredFiles.size).toBe(errors);
        expect(loads).toBe(errors ? 1 : 2);
        await Promise.resolve(imageCache.get(A)?.image).catch(() => {});
        // the workers decode the Blob that the image was loaded from
        const { blob } = imageCache.get(A)!;
        expect(blob).not.toBe(file.blob);
        expect(blob !== undefined).toBe(!errors);
      },
    );

    it("pastes the clipboard after a copy from a text field", async () => {
      const copy = copyToClipboard([image(A), image(B, 200)], files());
      const input = document.createElement("input");
      document.body.append(input);
      input.dispatchEvent(new Event("copy", { bubbles: true }));
      input.remove();
      expect(getPendingCopy()).toBeNull();
      pasteOldText();
      await waitFor(() => expect(h.elements).toHaveLength(1));
      expect(h.elements[0].type).toBe("text");
      await copy;
      expect(written).toEqual([]);
    });
  });
});
