import React from "react";
import { vi } from "vitest";

import { MIME_TYPES } from "@excalidraw/common";

import { actionPaste } from "../actions/actionClipboard";
import { createPasteEvent } from "../clipboard";
import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import { mockMultipleHTMLImageElements } from "./helpers/mocks";
import { act, GlobalTestState, render, waitFor } from "./test-utils";

import type { ExcalidrawProps } from "../types";

const { h } = window;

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

const queryErrorDialog = () => document.querySelector(".Dialog");

const setup = async (props: Partial<ExcalidrawProps> = {}) => {
  await render(
    <Excalidraw
      compressImageFile={async (file) => file}
      autoFocus
      handleKeyboardGlobally
      {...props}
    />,
  );
  mockMultipleHTMLImageElements([[100, 100]]);
};

const dropFile = (file: File) => API.drop([{ kind: "file", file }]);

const pasteFiles = (files: File[]) =>
  act(() => {
    document.dispatchEvent(createPasteEvent({ files }));
  });

const pngFile = () => API.loadFile("./fixtures/smiley.png");

const invalidSvgFile = () =>
  new File(["<svg"], "broken.svg", { type: MIME_TYPES.svg });

const textFile = () => new File(["hello"], "notes.txt", { type: "text/plain" });

/**
 * Each case: what triggers the error, the code `onError` gets, and whether
 * the editor shows its error dialog without `onError`.
 */
const CASES: {
  name: string;
  code: string;
  props?: Partial<ExcalidrawProps>;
  trigger: () => Promise<unknown>;
  dialogWithoutOnError: boolean;
}[] = [
  {
    name: "a dropped file that is not an image",
    code: "unsupportedFileType",
    trigger: async () => dropFile(textFile()),
    dialogWithoutOnError: false,
  },
  {
    name: "a dropped image over the size limit",
    code: "fileTooBig",
    props: { imageOptions: { maxFileSizeBytes: 1 } },
    trigger: async () => dropFile(await pngFile()),
    dialogWithoutOnError: true,
  },
  {
    name: "a dropped SVG with invalid markup",
    code: "svgInsertFailed",
    trigger: async () => dropFile(invalidSvgFile()),
    dialogWithoutOnError: true,
  },
  {
    name: "a pasted image with the image tool disabled",
    code: "imageToolDisabled",
    props: { UIOptions: { tools: { image: false } } },
    trigger: async () => pasteFiles([await pngFile()]),
    dialogWithoutOnError: true,
  },
  {
    name: "a paste that cannot read the system clipboard",
    code: "pasteReadFailed",
    trigger: async () => {
      vi.stubGlobal("navigator", {
        ...navigator,
        clipboard: {
          read: () => Promise.reject(new Error("blocked")),
          readText: () => Promise.reject(new Error("blocked")),
        },
      });
      await act(() => h.app.actionManager.executeAction(actionPaste));
    },
    dialogWithoutOnError: true,
  },
];

// A rejected promise that is handled from the start, so Node does not report
// it as an unhandled rejection before the editor awaits it (vitest fails the
// run on one). The editor still sees the rejection.
const rejectedInitialData = () => {
  const promise = Promise.reject(new Error("no scene"));
  promise.catch(() => {});
  return promise;
};

describe("MyOC regression: onError", () => {
  beforeEach(() => {
    // the paste handler checks that the pointer is over the canvas
    Object.assign(document, {
      elementFromPoint: () => GlobalTestState.canvas,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each(CASES)(
    "reports $name as $code and shows no error UI",
    async ({ code, props, trigger }) => {
      const onError = vi.fn();
      await setup({ ...props, onError });

      await trigger();

      await waitFor(() =>
        expect(onError).toHaveBeenCalledWith(
          expect.objectContaining({ code, message: expect.any(String) }),
        ),
      );
      expect(onError.mock.calls[0][0].message).not.toBe("");
      expect(h.state.errorMessage).toBeNull();
      expect(h.state.toast).toBeNull();
      expect(queryErrorDialog()).toBeNull();
    },
  );

  it.each(CASES.filter((testCase) => testCase.dialogWithoutOnError))(
    "without onError, shows $name in the error dialog",
    async ({ props, trigger }) => {
      await setup(props);

      await trigger();

      await waitFor(() => expect(h.state.errorMessage).toBeTruthy());
      expect(queryErrorDialog()).not.toBeNull();
    },
  );

  it("without onError, a dropped file that is not an image shows nothing", async () => {
    await setup();
    const reportError = vi.spyOn(h.app, "reportError");

    await dropFile(textFile());

    await waitFor(() =>
      expect(reportError).toHaveBeenCalledWith(
        expect.objectContaining({ code: "unsupportedFileType" }),
        expect.any(Function),
      ),
    );
    expect(h.state.errorMessage).toBeNull();
    expect(queryErrorDialog()).toBeNull();
  });

  it("reports a failed initialData as initialDataFailed, with no dialog", async () => {
    const onError = vi.fn();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await render(
      <Excalidraw initialData={rejectedInitialData()} onError={onError} />,
    );

    await waitFor(() =>
      expect(onError).toHaveBeenCalledWith(
        expect.objectContaining({
          code: "initialDataFailed",
          message: "no scene",
        }),
      ),
    );
    expect(h.state.errorMessage).toBeNull();
    expect(queryErrorDialog()).toBeNull();
  });

  it("without onError, a failed initialData shows the error dialog", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await render(<Excalidraw initialData={rejectedInitialData()} />);

    await waitFor(() => expect(h.state.errorMessage).toBe("no scene"));
  });

  it("reports a missing element link target as elementLinkNotFound, with no toast", async () => {
    const onError = vi.fn();
    await setup({ onError });

    act(() => {
      h.app.viewport.setViewport({
        target: `${window.location.origin}/?element=missing`,
      });
    });

    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({ code: "elementLinkNotFound" }),
    );
    expect(h.state.toast).toBeNull();
  });

  it("without onError, a missing element link target shows a toast", async () => {
    await setup();

    act(() => {
      h.app.viewport.setViewport({
        target: `${window.location.origin}/?element=missing`,
      });
    });

    expect(h.state.toast?.message).toBeTruthy();
  });
});
