import React from "react";

import { MIME_TYPES } from "@excalidraw/common";
import { vi } from "vitest";

import { serializeAsJSON } from "../data/json";
import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import { mockMultipleHTMLImageElements } from "./helpers/mocks";
import { act, fireEvent, GlobalTestState, render, waitFor } from "./test-utils";

const { h } = window;

// jsdom has no DragEvent constructor. MouseEvent supplies the coordinates and
// modifier keys, and the data store models files being protected until drop.
const drag = (
  target: Element,
  type: string,
  {
    files = [],
    types = ["Files"],
    ...init
  }: MouseEventInit & { files?: File[]; types?: string[] } = {},
) => {
  const event = new target.ownerDocument.defaultView!.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: 200,
    clientY: 200,
    ...init,
  });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      dropEffect: "none",
      types,
      files: type === "drop" ? files : [],
      items: files.map((file) => ({
        kind: "file",
        type: file.type,
        getAsFile: () => (type === "drop" ? file : null),
      })),
    },
  });
  fireEvent(target, event);
  return event as MouseEvent & { dataTransfer: { dropEffect: string } };
};

// jsdom's Blob has no text(); the SVG normalization reads it
const blobText = Object.getOwnPropertyDescriptor(Blob.prototype, "text");
beforeAll(() => {
  Object.defineProperty(Blob.prototype, "text", {
    configurable: true,
    value(this: Blob) {
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsText(this);
      });
    },
  });
});
afterAll(() => {
  if (blobText) {
    Object.defineProperty(Blob.prototype, "text", blobText);
  } else {
    Reflect.deleteProperty(Blob.prototype, "text");
  }
});

const sceneFile = () =>
  new h.app.ownerWindow.File(
    [
      serializeAsJSON(
        [API.createElement({ type: "ellipse", id: "existing" })],
        { ...h.state, viewBackgroundColor: "#ff0000" },
        {},
        "local",
      ),
    ],
    "scene.excalidraw",
    { type: MIME_TYPES.json },
  );

// MyOC: nothing replaces the scene. A dropped scene file does nothing, and an
// image with a scene inside inserts as a plain image.
describe("MyOC regression: drops never replace or merge a scene", () => {
  const onError = vi.fn();

  beforeEach(async () => {
    onError.mockClear();
    await render(
      <Excalidraw
        onError={onError}
        compressImageFile={async (file) => file}
        initialData={{
          elements: [API.createElement({ type: "rectangle", id: "existing" })],
          appState: { viewBackgroundColor: "#ffffff" },
        }}
      />,
    );
  });

  it.each([false, true])(
    "a dropped scene file changes nothing (Shift: %s)",
    async (shiftKey) => {
      const canvas = GlobalTestState.interactiveCanvas;
      const original = h.elements[0];
      drag(canvas, "dragenter");
      drag(canvas, "dragover");
      expect(document.querySelector(".file-drop-overlay")).toBeNull();

      drag(canvas, "drop", { files: [sceneFile()], shiftKey });
      // the drop handler is done once it reports the file
      await waitFor(() =>
        expect(onError).toHaveBeenCalledWith(
          expect.objectContaining({ code: "unsupportedFileType" }),
        ),
      );
      expect(h.elements).toEqual([original]);
      expect(h.state.viewBackgroundColor).toBe("#ffffff");
      expect(h.state.toast).toBeNull();
      expect(API.getUndoStack()).toHaveLength(0);
    },
  );

  it.each([
    ["png", false],
    ["png", true],
    ["svg", false],
    ["svg", true],
  ])(
    "a %s image with a scene inside inserts as an image (Shift: %s)",
    async (format, shiftKey) => {
      // jsdom loads no images
      mockMultipleHTMLImageElements([[100, 100]]);
      const file = await API.loadFile(
        `./fixtures/smiley_embedded_v2.${format}`,
      );
      drag(GlobalTestState.interactiveCanvas, "drop", {
        files: [file],
        shiftKey,
      });
      await waitFor(() =>
        expect(h.elements).toEqual([
          expect.objectContaining({ id: "existing" }),
          expect.objectContaining({ type: "image" }),
        ]),
      );
      expect(h.state.viewBackgroundColor).toBe("#ffffff");
      expect(h.state.toast).toBeNull();
      vi.unstubAllGlobals();
    },
  );
});

describe("ignoring drops", () => {
  it.each([
    ["in view mode", { viewModeEnabled: true }],
    ["when non-interactive", { interaction: false as const }],
  ])(
    "%s, cancels the browser default and changes nothing",
    async (_, props) => {
      await render(
        <Excalidraw
          {...props}
          initialData={{
            elements: [
              API.createElement({ type: "rectangle", id: "existing" }),
            ],
            appState: { viewBackgroundColor: "#ffffff" },
          }}
        />,
      );
      const canvas = GlobalTestState.interactiveCanvas;
      const original = h.elements[0];

      drag(canvas, "dragenter");
      const dragOver = drag(canvas, "dragover");
      expect(dragOver.defaultPrevented).toBe(true);
      expect(dragOver.dataTransfer.dropEffect).toBe("none");

      const drop = drag(canvas, "drop", { files: [sceneFile()] });
      expect(drop.defaultPrevented).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(h.elements).toEqual([original]);
      expect(h.state.viewBackgroundColor).toBe("#ffffff");
    },
  );
});

it("cancels file drags over a modal so the browser doesn't open the file", async () => {
  await render(<Excalidraw />);
  act(() => h.app.setState({ openDialog: { name: "help" } }));
  const modal = await waitFor(() => {
    const modal = document.querySelector(".excalidraw-modal-container .Modal");
    expect(modal).not.toBeNull();
    return modal!;
  });
  expect(GlobalTestState.interactiveCanvas.closest(".excalidraw")).not.toBe(
    modal.closest(".excalidraw"),
  );

  const dragOver = drag(modal, "dragover");
  expect(dragOver.defaultPrevented).toBe(true);
  expect(dragOver.dataTransfer.dropEffect).toBe("none");
  expect(drag(modal, "drop").defaultPrevented).toBe(true);

  // text can still be dropped natively, e.g. into a modal's inputs
  expect(
    drag(modal, "dragover", { types: [MIME_TYPES.text] }).defaultPrevented,
  ).toBe(false);
});
