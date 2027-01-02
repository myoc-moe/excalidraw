import { createHash, webcrypto } from "node:crypto";

import {
  KEYS,
  MIME_TYPES,
  randomId,
  reseed,
  sceneCoordsToViewportCoords,
} from "@excalidraw/common";

import {
  CaptureUpdateAction,
  gifFrames,
  hasActiveGifDecode,
  newElementWith,
} from "@excalidraw/element";

import type {
  ExcalidrawImageElement,
  FileId,
  NonDeletedExcalidrawElement,
} from "@excalidraw/element/types";

import * as blobModule from "../data/blob";
import * as filesystemModule from "../data/filesystem";
import { serializeAsJSON } from "../data/json";
import { encodePngMetadata } from "../data/image";
import { Excalidraw } from "../index";
import {
  clipOutOccludersAbove,
  getImageOverlayOccluders,
  renderImageErrorIcon,
} from "../renderer/interactiveScene";

import { createPasteEvent } from "../clipboard";

import { encodeGif } from "../../element/tests/encodeGif";

import { API } from "./helpers/api";
import { mockMultipleHTMLImageElements } from "./helpers/mocks";
import { Keyboard, Pointer, UI } from "./helpers/ui";
import {
  act,
  fireEvent,
  GlobalTestState,
  render,
  screen,
  unmountComponent,
  waitFor,
} from "./test-utils";
import {
  DEER_IMAGE_DIMENSIONS,
  SMILEY_IMAGE_DIMENSIONS,
} from "./fixtures/constants";

import { INITIALIZED_IMAGE_PROPS } from "./helpers/constants";

import type { MockInstance } from "vitest";

import type { UnsupportedImageFileTypeError } from "../errors";

import type { BinaryFiles, DataURL, ExcalidrawProps } from "../types";

const { h } = window;

// captured before any test stubs it
const realGenerateIdFromFile = blobModule.generateIdFromFile;

/** a file with 2 frames */
const GIF_BYTES = encodeGif({
  width: 100,
  height: 100,
  palette: [0, 0, 0, 255, 0, 0],
  frames: [0, 1].map((color) => ({
    width: 100,
    height: 100,
    colors: new Uint8Array(100 * 100).fill(color),
  })),
});

export const setupImageTest = async (
  sizes: { width: number; height: number }[],
  props: Partial<ExcalidrawProps> = {},
) => {
  await render(
    <Excalidraw
      compressImageFile={async (file: File) => file}
      autoFocus={true}
      handleKeyboardGlobally={true}
      {...props}
    />,
  );

  h.state.height = 1000;

  mockMultipleHTMLImageElements(sizes.map((size) => [size.width, size.height]));
};

describe("resizeImageFile", () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
  });

  it("returns the original file when it already fits the max dimensions", async () => {
    mockMultipleHTMLImageElements([[100, 100]]);

    const imageFile = new File([new Uint8Array([1, 2, 3])], "image.png", {
      type: MIME_TYPES.png,
    });

    await expect(
      blobModule.resizeImageFile(imageFile, { maxWidthOrHeight: 200 }),
    ).resolves.toBe(imageFile);
  });
});

describe("image insertion", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();

    reseed(7);

    const generateIdSpy = vi.spyOn(blobModule, "generateIdFromFile");
    const resizeFileSpy = vi.spyOn(blobModule, "resizeImageFile");

    generateIdSpy.mockImplementation(() =>
      Promise.resolve(randomId() as FileId),
    );
    resizeFileSpy.mockImplementation((file: File) => Promise.resolve(file));

    Object.assign(document, {
      elementFromPoint: () => GlobalTestState.canvas,
    });
  });

  const setup = () =>
    setupImageTest([DEER_IMAGE_DIMENSIONS, SMILEY_IMAGE_DIMENSIONS]);

  it("defaults placeholder transitions to 300ms", async () => {
    await setup();
    expect(h.app.props.imageOptions.placeholderTransitionDuration).toBe(300);
  });

  const assert = async () => {
    await waitFor(() => {
      expect(h.elements).toEqual([
        expect.objectContaining({
          ...INITIALIZED_IMAGE_PROPS,
          ...DEER_IMAGE_DIMENSIONS,
        }),
        expect.objectContaining({
          ...INITIALIZED_IMAGE_PROPS,
          ...SMILEY_IMAGE_DIMENSIONS,
        }),
      ]);
    });
    // Not placed on top of each other
    const dimensionsSet = new Set(h.elements.map((el) => `${el.x}-${el.y}`));
    expect(dimensionsSet.size).toEqual(h.elements.length);
  };

  it("should eventually initialize all dropped images", async () => {
    await setup();

    const files = await Promise.all([
      API.loadFile("./fixtures/deer.png"),
      API.loadFile("./fixtures/smiley.png"),
    ]);
    await API.drop(files.map((file) => ({ kind: "file", file })));

    await assert();
  });

  it("stores dropped text/uri-list url in image custom data", async () => {
    await setupImageTest([DEER_IMAGE_DIMENSIONS]);

    const url = "https://example.com/image.jpg";

    await API.drop([
      {
        kind: "string",
        type: "text/uri-list",
        value: `# source image\n${url}`,
      },
      { kind: "file", file: await API.loadFile("./fixtures/deer.png") },
    ]);

    await waitFor(() => {
      expect(h.elements[0]).toEqual(
        expect.objectContaining({
          customData: expect.objectContaining({
            src: url,
            rawDragData: expect.objectContaining({
              types: expect.arrayContaining(["text/uri-list", "Files"]),
              data: expect.objectContaining({
                "text/uri-list": `# source image\n${url}`,
              }),
              parsedItems: expect.arrayContaining([
                {
                  kind: "string",
                  type: "text/uri-list",
                  value: `# source image\n${url}`,
                },
                expect.objectContaining({
                  kind: "file",
                  type: MIME_TYPES.png,
                  file: expect.objectContaining({
                    name: "deer.png",
                    type: MIME_TYPES.png,
                  }),
                }),
              ]),
            }),
          }),
        }),
      );
    });
  });

  it("MyOC regression: preserves API image custom data", async () => {
    await setupImageTest([DEER_IMAGE_DIMENSIONS]);

    const customData = {
      capturedAt: "2026-08-29T12:00:00.000Z",
      sourceUrl: "https://example.com/image.png",
      extensionUrlRuleId: "example-rule",
    };

    await act(async () => {
      await h.app.api.addImageElementsToScene(
        [{ file: await API.loadFile("./fixtures/deer.png"), customData }],
        100,
        100,
      );
    });

    await waitFor(() => {
      expect(h.elements).toEqual([
        expect.objectContaining({
          ...INITIALIZED_IMAGE_PROPS,
          ...DEER_IMAGE_DIMENSIONS,
          customData,
        }),
      ]);
    });
  });

  it("MyOC regression: normalizes octet-stream API image files before validation", async () => {
    await setupImageTest([DEER_IMAGE_DIMENSIONS]);

    const customData = {
      sourceUrl: "https://example.com/19506381_g5Ue4vMkRTtFgDi.png",
    };
    const imageFile = await API.loadFile("./fixtures/deer.png");
    const file = new File([imageFile], "19506381_g5Ue4vMkRTtFgDi.png", {
      type: "application/octet-stream",
    });

    await act(async () => {
      await h.app.api.addImageElementsToScene([{ file, customData }], 100, 100);
    });

    await waitFor(() => {
      expect(h.elements).toEqual([
        expect.objectContaining({
          ...INITIALIZED_IMAGE_PROPS,
          ...DEER_IMAGE_DIMENSIONS,
          customData,
        }),
      ]);
    });
  });

  it("MyOC regression: rejects unsupported API image files with their reason", async () => {
    await setupImageTest([DEER_IMAGE_DIMENSIONS]);

    const file = new File([new Uint8Array([1, 2, 3])], "capture.pdf", {
      type: "application/pdf",
    });

    const expectedError: Partial<UnsupportedImageFileTypeError> = {
      name: "UnsupportedImageFileTypeError",
      code: "UNSUPPORTED_IMAGE_FILE_TYPE",
      fileName: "capture.pdf",
      mimeType: "application/pdf",
      message: "Unsupported file type. capture.pdf (application/pdf)",
    };

    await expect(
      h.app.api.addImageElementsToScene(
        [
          {
            file,
            customData: { sourceUrl: "https://example.com/document.pdf" },
          },
        ],
        100,
        100,
      ),
    ).rejects.toMatchObject(expectedError);
    expect(h.elements).toEqual([]);
  });

  it("should eventually initialize all pasted images", async () => {
    await setup();

    document.dispatchEvent(
      createPasteEvent({
        files: await Promise.all([
          API.loadFile("./fixtures/deer.png"),
          API.loadFile("./fixtures/smiley.png"),
        ]),
      }),
    );

    await assert();
  });

  it("MyOC regression: exits view mode and inserts pasted images by default", async () => {
    await setupImageTest([DEER_IMAGE_DIMENSIONS]);
    API.setAppState({ viewModeEnabled: true });

    document.dispatchEvent(
      createPasteEvent({
        files: [await API.loadFile("./fixtures/deer.png")],
      }),
    );

    await waitFor(() => {
      expect(h.state.viewModeEnabled).toBe(false);
      expect(h.elements).toEqual([
        expect.objectContaining({
          ...INITIALIZED_IMAGE_PROPS,
          ...DEER_IMAGE_DIMENSIONS,
        }),
      ]);
    });
  });

  it("MyOC regression: can reject image paste in view mode and notify the host", async () => {
    const onViewModeImageInsertRejected = vi.fn();
    await setupImageTest([DEER_IMAGE_DIMENSIONS], {
      viewModeEnabled: true,
      viewModeImageInsertBehavior: "reject",
      onViewModeImageInsertRejected,
    });

    const file = await API.loadFile("./fixtures/deer.png");
    document.dispatchEvent(
      createPasteEvent({
        files: [file],
      }),
    );

    await waitFor(() => {
      expect(onViewModeImageInsertRejected).toHaveBeenCalledTimes(1);
    });
    expect(onViewModeImageInsertRejected).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "paste",
        files: [file],
      }),
    );
    expect(h.state.viewModeEnabled).toBe(true);
    expect(h.elements).toEqual([]);
  });

  it("MyOC regression: rejects image paste when viewModeOnly forces view mode", async () => {
    const onViewModeImageInsertRejected = vi.fn();
    await setupImageTest([DEER_IMAGE_DIMENSIONS], {
      viewModeOnly: true,
      onViewModeImageInsertRejected,
    });

    document.dispatchEvent(
      createPasteEvent({
        files: [await API.loadFile("./fixtures/deer.png")],
      }),
    );

    await waitFor(() => {
      expect(onViewModeImageInsertRejected).toHaveBeenCalledTimes(1);
    });
    expect(h.state.viewModeEnabled).toBe(true);
    expect(h.elements).toEqual([]);
  });

  it("MyOC regression: exits view mode and inserts dropped images by default", async () => {
    await setupImageTest([DEER_IMAGE_DIMENSIONS]);
    API.setAppState({ viewModeEnabled: true });

    expect(fireEvent.dragOver(GlobalTestState.interactiveCanvas)).toBe(false);

    await API.drop([
      { kind: "file", file: await API.loadFile("./fixtures/deer.png") },
    ]);

    await waitFor(() => {
      expect(h.state.viewModeEnabled).toBe(false);
      expect(h.elements).toEqual([
        expect.objectContaining({
          ...INITIALIZED_IMAGE_PROPS,
          ...DEER_IMAGE_DIMENSIONS,
        }),
      ]);
    });
  });

  it("MyOC regression: can reject image drop in view mode and notify the host", async () => {
    const onViewModeImageInsertRejected = vi.fn();
    await setupImageTest([DEER_IMAGE_DIMENSIONS], {
      viewModeEnabled: true,
      viewModeImageInsertBehavior: "reject",
      onViewModeImageInsertRejected,
    });

    const file = await API.loadFile("./fixtures/deer.png");
    await API.drop([{ kind: "file", file }]);

    await waitFor(() => {
      expect(onViewModeImageInsertRejected).toHaveBeenCalledTimes(1);
    });
    expect(onViewModeImageInsertRejected).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "drop",
        files: [file],
      }),
    );
    expect(h.state.viewModeEnabled).toBe(true);
    expect(h.elements).toEqual([]);
  });

  it("MyOC regression: rejects image drop when viewModeOnly forces view mode", async () => {
    const onViewModeImageInsertRejected = vi.fn();
    await setupImageTest([DEER_IMAGE_DIMENSIONS], {
      viewModeOnly: true,
      onViewModeImageInsertRejected,
    });

    await API.drop([
      { kind: "file", file: await API.loadFile("./fixtures/deer.png") },
    ]);

    await waitFor(() => {
      expect(onViewModeImageInsertRejected).toHaveBeenCalledTimes(1);
    });
    expect(h.state.viewModeEnabled).toBe(true);
    expect(h.elements).toEqual([]);
  });

  it("should eventually initialize all images added through image tool", async () => {
    await setup();

    const fileOpenSpy = vi.spyOn(filesystemModule, "fileOpen");
    fileOpenSpy.mockImplementation(
      async () =>
        await Promise.all([
          API.loadFile("./fixtures/deer.png"),
          API.loadFile("./fixtures/smiley.png"),
        ]),
    );
    UI.clickExtraTool("image");

    await assert();
  });

  it("preserves the original file name on the initialized image element", async () => {
    await setupImageTest([DEER_IMAGE_DIMENSIONS]);

    await API.drop([
      { kind: "file", file: await API.loadFile("./fixtures/deer.png") },
    ]);

    await waitFor(() => {
      expect(h.elements).toEqual([
        expect.objectContaining({
          ...INITIALIZED_IMAGE_PROPS,
          ...DEER_IMAGE_DIMENSIONS,
          fileName: "deer.png",
          thumbHash: expect.any(String),
        }),
      ]);
    });

    const imageElement = h.elements[0];
    if (imageElement.type !== "image" || !imageElement.fileId) {
      throw new Error("Expected an initialized image element");
    }
    expect(h.app.files[imageElement.fileId].thumbHash).toBe(
      imageElement.thumbHash,
    );
  });

  it("stores download progress outside app state and suppresses unchanged values", async () => {
    await setup();

    const fileId = "progress-file" as FileId;
    const progressListener = vi.fn();
    const onChange = vi.fn();
    const unsubscribeProgress =
      h.app.imageLoadingProgressEmitter.on(progressListener);
    const unsubscribeChange = h.app.api.onChange(onChange);

    h.app.api.setDownloadProgress(fileId, 0.25);
    h.app.api.setDownloadProgress(fileId, 0.25);
    expect(h.app.imageLoadingProgress.get(fileId)).toBe(0.25);
    expect(progressListener).toHaveBeenCalledTimes(1);

    h.app.api.setDownloadProgress(fileId, 2);
    expect(h.app.imageLoadingProgress.get(fileId)).toBe(1);
    expect(progressListener).toHaveBeenCalledTimes(2);

    h.app.api.setDownloadProgress(fileId, null);
    expect(h.app.imageLoadingProgress.has(fileId)).toBe(false);
    expect(progressListener).toHaveBeenCalledTimes(3);
    expect(onChange).not.toHaveBeenCalled();

    unsubscribeProgress();
    unsubscribeChange();
  });

  it("stores download error and upload status outside app state", async () => {
    await setup();

    const fileId = "status-file" as FileId;
    const statusListener = vi.fn();
    const onChange = vi.fn();
    const uploadAction = vi.fn();
    const errorAction = vi.fn();
    const unsubscribeStatus = h.app.imageStatusEmitter.on(statusListener);
    const unsubscribeChange = h.app.api.onChange(onChange);

    h.app.api.setDownloadError(fileId, {
      onClick: errorAction,
      backgroundColor: "#ff0000",
      color: "#ffffff",
      text: "Image failed",
    });
    h.app.api.setDownloadError(fileId, {
      onClick: errorAction,
      backgroundColor: "#ff0000",
      color: "#ffffff",
      text: "Image failed",
    });
    expect(h.app.imageStatus.get(fileId)?.downloadError).toEqual({
      onClick: errorAction,
      backgroundColor: "#ff0000",
      color: "#ffffff",
      text: "Image failed",
    });
    expect(statusListener).toHaveBeenCalledTimes(1);

    h.app.api.setUploadProgress(fileId, 0.25, {
      onClick: uploadAction,
      color: "#00ff00",
      trackColor: "#000000",
    });
    h.app.api.setUploadProgress(fileId, 0.25);
    expect(h.app.imageStatus.get(fileId)?.uploadProgress).toEqual({
      progress: 0.25,
      state: "uploading",
      onClick: uploadAction,
      color: "#00ff00",
      trackColor: "#000000",
    });
    expect(statusListener).toHaveBeenCalledTimes(2);

    h.app.api.setUploadProgress(fileId, 2);
    expect(h.app.imageStatus.get(fileId)?.uploadProgress?.progress).toBe(1);
    expect(statusListener).toHaveBeenCalledTimes(3);

    h.app.api.setUploadProgress(fileId, null);
    expect(h.app.imageStatus.get(fileId)?.uploadProgress).toBeNull();
    expect(statusListener).toHaveBeenCalledTimes(4);

    h.app.api.setUploadProgress(fileId, "pending");
    expect(h.app.imageStatus.get(fileId)?.uploadProgress).toEqual({
      state: "pending",
      progress: undefined,
    });
    expect(statusListener).toHaveBeenCalledTimes(5);

    h.app.api.setUploadProgress(fileId, "error", {
      text: "Cloud sync failed",
    });
    expect(h.app.imageStatus.get(fileId)?.uploadProgress).toEqual({
      state: "error",
      progress: undefined,
      text: "Cloud sync failed",
    });
    expect(statusListener).toHaveBeenCalledTimes(6);

    h.app.api.setUploadProgress(fileId, "error");
    expect(h.app.imageStatus.get(fileId)?.uploadProgress).toEqual({
      state: "error",
      progress: undefined,
      text: "Cloud sync failed",
    });
    expect(statusListener).toHaveBeenCalledTimes(6);

    h.app.api.setDownloadError(fileId, null);
    expect(h.app.imageStatus.get(fileId)).toEqual({
      downloadError: null,
      uploadProgress: {
        state: "error",
        progress: undefined,
        text: "Cloud sync failed",
      },
    });
    expect(statusListener).toHaveBeenCalledTimes(7);

    h.app.api.setUploadProgress(fileId, null);
    expect(h.app.imageStatus.get(fileId)).toEqual({
      downloadError: null,
      uploadProgress: null,
    });
    expect(statusListener).toHaveBeenCalledTimes(8);

    h.app.api.setDownloadError(fileId, {
      text: "Image failed again",
    });
    expect(h.app.imageStatus.get(fileId)).toEqual({
      downloadError: {
        text: "Image failed again",
      },
      uploadProgress: null,
    });
    expect(statusListener).toHaveBeenCalledTimes(9);

    h.app.api.setUploadProgress(fileId, "error", {
      text: "Cloud sync failed again",
    });
    expect(h.app.imageStatus.get(fileId)).toEqual({
      downloadError: {
        text: "Image failed again",
      },
      uploadProgress: {
        state: "error",
        progress: undefined,
        text: "Cloud sync failed again",
      },
    });
    expect(statusListener).toHaveBeenCalledTimes(10);

    h.app.api.setUploadProgress(fileId, null);
    expect(h.app.imageStatus.get(fileId)).toEqual({
      downloadError: {
        text: "Image failed again",
      },
      uploadProgress: null,
    });
    expect(statusListener).toHaveBeenCalledTimes(11);
    expect(onChange).not.toHaveBeenCalled();

    unsubscribeStatus();
    unsubscribeChange();
  });

  it("runs image status actions from canvas clicks", async () => {
    await setup();

    const fileId = "action-file" as FileId;
    const uploadAction = vi.fn();
    API.setElements([
      API.createElement({
        type: "image",
        x: 100,
        y: 100,
        width: 100,
        height: 100,
        fileId,
      }),
    ]);

    h.app.api.setUploadProgress(fileId, 0.5, {
      onClick: uploadAction,
    });

    const { x: clientX, y: clientY } = sceneCoordsToViewportCoords(
      { sceneX: 185, sceneY: 115 },
      h.state,
    );

    fireEvent.click(GlobalTestState.interactiveCanvas, {
      button: 0,
      clientX,
      clientY,
    });

    expect(uploadAction).toHaveBeenCalledWith(fileId);

    const uploadStatusAction = vi.fn();
    h.app.api.setUploadProgress(fileId, "error", {
      text: "Cloud sync failed",
      onClick: uploadStatusAction,
    });

    fireEvent.click(GlobalTestState.interactiveCanvas, {
      button: 0,
      clientX,
      clientY,
    });

    expect(uploadStatusAction).toHaveBeenCalledWith(fileId);
  });

  it("MyOC regression: a covered image status icon takes no clicks", async () => {
    await setup();

    const fileId = "covered-file" as FileId;
    const errorAction = vi.fn();
    const covered = API.createElement({
      type: "image",
      x: 100,
      y: 100,
      width: 100,
      height: 100,
      fileId,
    });
    h.app.api.setDownloadError(fileId, { onClick: errorAction });

    const clickIcon = () => {
      const { x: clientX, y: clientY } = sceneCoordsToViewportCoords(
        { sceneX: 150, sceneY: 150 },
        h.state,
      );
      fireEvent.click(GlobalTestState.interactiveCanvas, {
        button: 0,
        clientX,
        clientY,
      });
    };

    const cover = (
      type: "image" | "rectangle" | "ellipse" | "diamond",
      x: number,
      y: number,
      opacity = 100,
    ) =>
      API.createElement({
        type,
        x,
        y,
        width: 100,
        height: 100,
        backgroundColor: "#ffffff",
        fillStyle: "solid",
        opacity,
      });

    for (const type of ["image", "rectangle", "ellipse", "diamond"] as const) {
      API.setElements([covered, cover(type, 110, 110)]);
      clickIcon();
    }
    expect(errorAction).not.toHaveBeenCalled();

    // below the image, see-through, or only the bounding box is over the icon
    for (const elements of [
      [cover("image", 110, 110), covered],
      [covered, cover("image", 110, 110, 50)],
      [covered, cover("diamond", 145, 145)],
      [covered, cover("ellipse", 145, 145)],
    ]) {
      errorAction.mockClear();
      API.setElements(elements);
      clickIcon();
      expect(errorAction).toHaveBeenCalledWith(fileId);
    }
  });

  it("keeps temporary image placeholders out of files and replaces them with canonical files", async () => {
    await setupImageTest(
      [
        { width: 32, height: 32 },
        { width: 64, height: 64 },
      ],
      { imageOptions: { placeholderTransitionDuration: 10_000 } },
    );

    const fileId = "placeholder-file" as FileId;
    API.setElements([
      API.createElement({
        type: "image",
        fileId,
        width: 100,
        height: 100,
      }),
    ]);
    const file = await API.loadFile("./fixtures/deer.png");
    const onChange = vi.fn();
    const unsubscribeChange = h.app.api.onChange(onChange);

    await h.app.api.addImagePlaceholder(fileId, file);
    const temporaryImage = h.app.imageCache.get(fileId)?.image;
    expect(temporaryImage).toBeInstanceOf(HTMLImageElement);
    expect(h.app.api.getFiles()[fileId]).toBeUndefined();
    expect(onChange).not.toHaveBeenCalled();
    unsubscribeChange();

    h.app.api.setDownloadProgress(fileId, 1);
    const fileDataURL = await blobModule.getDataURL(file);
    act(() => {
      h.app.api.addFiles([
        {
          id: fileId,
          fileName: file.name,
          mimeType: MIME_TYPES.png,
          dataURL: fileDataURL,
          created: Date.now(),
        },
      ]);
    });

    await waitFor(() => {
      expect(h.app.api.getFiles()[fileId]).toBeDefined();
      expect(h.app.imageCache.get(fileId)?.image).toBeInstanceOf(
        HTMLImageElement,
      );
      expect(h.app.imageCache.get(fileId)?.image).not.toBe(temporaryImage);
      expect(h.app.imageCache.get(fileId)?.placeholderImage).toBe(
        temporaryImage,
      );
      expect(h.app.imageCache.get(fileId)?.transitionStart).toEqual(
        expect.any(Number),
      );
      expect(h.app.imageLoadingProgress.has(fileId)).toBe(false);
    });
  });

  it("MyOC: starts no cross-fade when the file loads while it is spoiler-hidden", async () => {
    await setupImageTest(
      [
        { width: 32, height: 32 },
        { width: 64, height: 64 },
      ],
      { imageOptions: { placeholderTransitionDuration: 10_000 } },
    );

    const fileId = "hidden-placeholder-file" as FileId;
    API.setElements([
      API.createElement({
        type: "image",
        fileId,
        width: 100,
        height: 100,
      }),
    ]);
    act(() => h.app.api.markFileSpoilered(fileId, true));
    const file = await API.loadFile("./fixtures/deer.png");

    await h.app.api.addImagePlaceholder(fileId, file);
    const temporaryImage = h.app.imageCache.get(fileId)?.image;
    expect(temporaryImage).toBeInstanceOf(HTMLImageElement);

    // cleared in the same step that ends the cross-fade of a hidden file
    h.app.api.setDownloadProgress(fileId, 1);
    const fileDataURL = await blobModule.getDataURL(file);
    act(() => {
      h.app.api.addFiles([
        {
          id: fileId,
          fileName: file.name,
          mimeType: MIME_TYPES.png,
          dataURL: fileDataURL,
          created: Date.now(),
        },
      ]);
    });

    await waitFor(() => {
      expect(h.app.imageCache.get(fileId)?.image).toBeInstanceOf(
        HTMLImageElement,
      );
      expect(h.app.imageCache.get(fileId)?.image).not.toBe(temporaryImage);
      expect(h.app.imageLoadingProgress.has(fileId)).toBe(false);
    });
    expect(h.app.imageCache.get(fileId)?.transitionStart).toBeUndefined();
    expect(h.app.imageCache.get(fileId)?.placeholderImage).toBeUndefined();
  });

  describe("MyOC regression: full image after a placeholder thumbnail", () => {
    type ImageCache = typeof h.app.imageCache;
    type ImageCacheEntry = ReturnType<ImageCache["get"]>;

    let setSpy: MockInstance<ImageCache["set"]> | undefined;
    let deleteSpy: MockInstance<ImageCache["delete"]> | undefined;

    afterEach(() => {
      setSpy?.mockRestore();
      deleteSpy?.mockRestore();
      setSpy = undefined;
      deleteSpy = undefined;
    });

    const GIF_DATA_URL = `data:${MIME_TYPES.gif};base64,${btoa(
      String.fromCharCode(...GIF_BYTES),
    )}` as DataURL;

    const createImageElement = (fileId: FileId) => {
      API.setElements([
        API.createElement({
          type: "image",
          fileId,
          width: 100,
          height: 100,
        }),
      ]);
    };

    const addLoadedPlaceholder = async (
      fileId: FileId,
      thumbnailFile?: File,
    ) => {
      createImageElement(fileId);
      const file = await API.loadFile("./fixtures/deer.png");
      await h.app.api.addImagePlaceholder(fileId, thumbnailFile ?? file);
      const thumbnail = h.app.imageCache.get(fileId)?.image;
      expect(thumbnail).toBeInstanceOf(HTMLImageElement);
      return { file, thumbnail };
    };

    /** The next `new Image()` loads or fails only when the test says so. */
    const holdNextImageLoad = () => {
      const BaseImage = globalThis.Image;
      const held: { load?: () => void; fail?: () => void } = {};
      let isNext = true;
      vi.stubGlobal(
        "Image",
        class extends BaseImage {
          constructor() {
            super();
            if (!isNext) {
              return;
            }
            isNext = false;
            // the base mock calls `onload` in a microtask: hide it until load()
            Object.defineProperty(this, "onload", {
              configurable: true,
              get: () => null,
              set: (onload: ((event: Event) => void) | null) => {
                held.load = () => onload?.(new Event("load"));
              },
            });
            held.fail = () => this.onerror?.(new Event("error"));
          }
        },
      );
      return held;
    };

    const spyOnImageCache = () => {
      setSpy = vi.spyOn(h.app.imageCache, "set");
      deleteSpy = vi.spyOn(h.app.imageCache, "delete");
    };

    const addFullImage = async (
      fileId: FileId,
      file: File,
      mimeType: typeof MIME_TYPES.png | typeof MIME_TYPES.gif,
      dataURL?: DataURL,
    ) => {
      const fullDataURL = dataURL ?? (await blobModule.getDataURL(file));
      act(() => {
        h.app.api.addFiles([
          {
            id: fileId,
            fileName: file.name,
            mimeType,
            dataURL: fullDataURL,
            created: Date.now(),
          },
        ]);
      });
    };

    const getRecordedEntries = (fileId: FileId): ImageCacheEntry[] =>
      (setSpy?.mock.calls ?? [])
        .filter(([id]) => id === fileId)
        .map(([, entry]) => entry);

    const expectNoBlurEntries = (fileId: FileId) => {
      // a missing entry also makes the renderer draw the blur
      expect(
        (deleteSpy?.mock.calls ?? []).filter(([id]) => id === fileId),
      ).toEqual([]);
      for (const entry of getRecordedEntries(fileId)) {
        expect(entry?.image).not.toBeInstanceOf(Promise);
        if (entry?.gifDecodeStatus === "pending") {
          expect(entry.gif).toBeDefined();
        }
      }
    };

    it("MyOC regression: never shows the blur after a placeholder thumbnail", async () => {
      await setupImageTest(
        [
          { width: 32, height: 32 },
          { width: 64, height: 64 },
        ],
        { imageOptions: { placeholderTransitionDuration: 10_000 } },
      );
      const fileId = "progressive-png-file" as FileId;
      const { file, thumbnail } = await addLoadedPlaceholder(fileId);

      spyOnImageCache();
      await addFullImage(fileId, file, MIME_TYPES.png);

      await waitFor(() => {
        expect(h.app.imageCache.get(fileId)?.transitionStart).toEqual(
          expect.any(Number),
        );
      });

      const finalEntry = h.app.imageCache.get(fileId);
      expect(finalEntry?.image).toBeInstanceOf(HTMLImageElement);
      expect(finalEntry?.image).not.toBe(thumbnail);
      expect(finalEntry?.placeholderImage).toBe(thumbnail);
      expectNoBlurEntries(fileId);
    });

    it("MyOC regression: never shows the blur or GIF decode placeholder after a placeholder thumbnail", async () => {
      await setupImageTest(
        [
          { width: 32, height: 32 },
          { width: 64, height: 64 },
        ],
        { imageOptions: { placeholderTransitionDuration: 10_000 } },
      );
      const fileId = "progressive-gif-file" as FileId;
      const { file, thumbnail } = await addLoadedPlaceholder(fileId);

      spyOnImageCache();
      await addFullImage(fileId, file, MIME_TYPES.gif, GIF_DATA_URL);

      await waitFor(() => {
        expect(h.app.imageCache.get(fileId)?.transitionStart).toEqual(
          expect.any(Number),
        );
      });

      const finalEntry = h.app.imageCache.get(fileId);
      expect(finalEntry?.image).toBeInstanceOf(HTMLImageElement);
      expect(finalEntry?.image).not.toBe(thumbnail);
      expect(finalEntry?.placeholderImage).toBe(thumbnail);
      expect(finalEntry?.gifDecodeStatus).toBe("success");
      expect(finalEntry?.gif?.frames).toHaveLength(2);
      expectNoBlurEntries(fileId);
    });

    it("MyOC regression: shows the full image without waiting for a thumbnail that still decodes", async () => {
      await setupImageTest([
        { width: 32, height: 32 },
        { width: 64, height: 64 },
      ]);
      const thumbnailLoad = holdNextImageLoad();
      const fileId = "progressive-slow-thumbnail-file" as FileId;
      createImageElement(fileId);
      const file = await API.loadFile("./fixtures/deer.png");
      const placeholderPromise = h.app.api.addImagePlaceholder(fileId, file);
      await waitFor(() => {
        expect(thumbnailLoad.load).toBeDefined();
      });

      await addFullImage(fileId, file, MIME_TYPES.png);

      await waitFor(() => {
        expect(h.app.imageCache.get(fileId)?.image).toBeInstanceOf(
          HTMLImageElement,
        );
      });
      const fullImage = h.app.imageCache.get(fileId)?.image;
      expect(h.app.imageCache.get(fileId)?.placeholderImage).toBeUndefined();

      thumbnailLoad.load!();
      await placeholderPromise;
      expect(h.app.imageCache.get(fileId)?.image).toBe(fullImage);
    });

    it("MyOC regression: shows the full image when a thumbnail that still decodes fails", async () => {
      await setupImageTest([
        { width: 32, height: 32 },
        { width: 64, height: 64 },
      ]);
      const thumbnailLoad = holdNextImageLoad();
      const fileId = "progressive-failed-thumbnail-file" as FileId;
      createImageElement(fileId);
      const file = await API.loadFile("./fixtures/deer.png");
      const placeholderPromise = h.app.api.addImagePlaceholder(fileId, file);
      await waitFor(() => {
        expect(thumbnailLoad.fail).toBeDefined();
      });

      await addFullImage(fileId, file, MIME_TYPES.png);
      thumbnailLoad.fail!();
      await expect(placeholderPromise).rejects.toThrow();

      await waitFor(() => {
        expect(h.app.imageCache.get(fileId)?.image).toBeInstanceOf(
          HTMLImageElement,
        );
        expect(h.app.imageLoadingProgress.has(fileId)).toBe(false);
      });
      expect(h.elements[0]).not.toEqual(
        expect.objectContaining({ status: "error" }),
      );
    });

    it("MyOC regression: still writes the error entry when the full image fails to load after a placeholder thumbnail", async () => {
      await setupImageTest([{ width: 32, height: 32 }]);
      const fileId = "progressive-failed-file" as FileId;
      const { file, thumbnail } = await addLoadedPlaceholder(
        fileId,
        // a PNG does not load late with a JPEG thumbnail
        new File(["thumbnail"], "thumbnail.jpg", { type: MIME_TYPES.jpg }),
      );

      spyOnImageCache();
      // the full image `new Image()` throws, so its load fails
      mockMultipleHTMLImageElements([]);
      await addFullImage(fileId, file, MIME_TYPES.png);

      await waitFor(() => {
        expect(getRecordedEntries(fileId)).not.toHaveLength(0);
      });

      const finalEntry = h.app.imageCache.get(fileId);
      expect(finalEntry?.image).toBeInstanceOf(Promise);
      await expect(finalEntry?.image).rejects.toBeDefined();
      expect(finalEntry?.placeholderImage).toBe(thumbnail);
    });

    it("MyOC regression: still writes the GIF error entry when the full GIF fails to decode after a placeholder thumbnail", async () => {
      await setupImageTest([
        { width: 32, height: 32 },
        { width: 64, height: 64 },
      ]);
      const fileId = "progressive-failed-gif-file" as FileId;
      const { file, thumbnail } = await addLoadedPlaceholder(fileId);

      spyOnImageCache();
      await addFullImage(
        fileId,
        file,
        MIME_TYPES.gif,
        `data:${MIME_TYPES.gif};base64,${btoa("malformed")}` as DataURL,
      );

      await waitFor(() => {
        expect(h.app.imageCache.get(fileId)?.gifDecodeStatus).toBe("error");
      });

      const finalEntry = h.app.imageCache.get(fileId);
      expect(finalEntry?.image).toBeInstanceOf(HTMLImageElement);
      expect(finalEntry?.image).not.toBe(thumbnail);
      expect(finalEntry?.gif).toBeUndefined();
      expect(finalEntry?.placeholderImage).toBe(thumbnail);
      expectNoBlurEntries(fileId);
    });
  });

  it("should use the provided image compressor for oversized images", async () => {
    const compressedFile = new File(["compressed"], "large.png", {
      type: MIME_TYPES.png,
    });
    const compressImageFile = vi.fn(async () => compressedFile);
    await setupImageTest([DEER_IMAGE_DIMENSIONS], { compressImageFile });
    h.state.dontResizeLimitMBs = 0;

    const largeFile = await API.loadFile("./fixtures/deer.png");

    await API.drop([{ kind: "file", file: largeFile }]);

    await waitFor(() => {
      expect(compressImageFile).toHaveBeenCalledWith(
        largeFile,
        expect.objectContaining({ maxWidthOrHeight: expect.any(Number) }),
      );
    });
    await waitFor(() => {
      expect(h.elements).toEqual([
        expect.objectContaining({
          ...INITIALIZED_IMAGE_PROPS,
          ...DEER_IMAGE_DIMENSIONS,
          fileName: "large.png",
        }),
      ]);
    });
    expect(blobModule.resizeImageFile).not.toHaveBeenCalled();
  });

  it("MyOC regression: generates image ids from compressed raster bytes", async () => {
    const compressedFile = new File(["compressed"], "compressed.png", {
      type: MIME_TYPES.png,
    });
    const calls: string[] = [];
    let fileReceivedByIdGenerator: File | null = null;
    const compressedFileId = "compressed-file-id" as FileId;
    const compressImageFile = vi.fn(async () => {
      calls.push("compress");
      return compressedFile;
    });
    const generateIdForFile = vi.fn(async (file: File) => {
      calls.push("generateId");
      fileReceivedByIdGenerator = file;
      return compressedFileId;
    });
    await setupImageTest([DEER_IMAGE_DIMENSIONS], {
      compressImageFile,
      generateIdForFile,
    });

    const originalFile = new File(["original"], "original.png", {
      type: MIME_TYPES.png,
    });

    await API.drop([{ kind: "file", file: originalFile }]);

    await waitFor(() => {
      expect(h.elements[0]).toEqual(
        expect.objectContaining({
          fileId: compressedFileId,
        }),
      );
    });

    expect(calls).toEqual(["compress", "generateId"]);
    expect(compressImageFile).toHaveBeenCalledWith(
      originalFile,
      expect.objectContaining({ maxWidthOrHeight: expect.any(Number) }),
    );
    expect(generateIdForFile).toHaveBeenCalledWith(compressedFile);
    expect(fileReceivedByIdGenerator).toBe(compressedFile);

    const fileData = h.app.api.getFiles()[compressedFileId];
    expect(fileData.id).toBe(compressedFileId);
    expect(await fileData.blob!.text()).toBe("compressed");
  });

  it("MyOC regression: preserves original GIF bytes and skips compression", async () => {
    const originalGif = new File([GIF_BYTES], "animated.gif", {
      type: MIME_TYPES.gif,
    });
    const gifFileId = "gif-file-id" as FileId;
    const compressImageFile = vi.fn(async () => {
      return new File(["compressed"], "animated.gif", {
        type: MIME_TYPES.gif,
      });
    });
    const generateIdForFile = vi.fn(async () => gifFileId);

    await setupImageTest([DEER_IMAGE_DIMENSIONS], {
      compressImageFile,
      generateIdForFile,
    });

    await API.drop([{ kind: "file", file: originalGif }]);

    await waitFor(() => {
      expect(h.elements[0]).toEqual(
        expect.objectContaining({
          fileId: gifFileId,
          gifPlayback: {
            frameIndex: 0,
            speed: 1,
            playing: true,
          },
        }),
      );
    });

    expect(compressImageFile).not.toHaveBeenCalled();
    expect(generateIdForFile).toHaveBeenCalledWith(originalGif);

    const fileData = h.app.api.getFiles()[gifFileId];
    expect(fileData.mimeType).toBe(MIME_TYPES.gif);
    expect(new Uint8Array(await fileData.blob!.arrayBuffer())).toEqual(
      GIF_BYTES,
    );
    expect(JSON.stringify(fileData)).not.toContain("frames");
    expect(JSON.stringify(h.elements[0])).not.toContain("Uint8ClampedArray");
  });

  it("stops treating a failed GIF decode as active", async () => {
    const gifFileId = "failed-gif-file-id" as FileId;

    await setupImageTest([DEER_IMAGE_DIMENSIONS], {
      generateIdForFile: async () => gifFileId,
    });

    await API.drop([
      {
        kind: "file",
        file: new File(["malformed-gif"], "malformed.gif", {
          type: MIME_TYPES.gif,
        }),
      },
    ]);

    await waitFor(() => {
      expect(h.app.imageCache.get(gifFileId)?.gifDecodeStatus).toBe("error");
    });

    expect(
      hasActiveGifDecode(h.app.scene.getNonDeletedElements(), h.app.imageCache),
    ).toBe(false);
  });

  it("MyOC regression: decodes the bytes of the host when the first GIF decode fails", async () => {
    const gifFileId = "reread-gif-file-id" as FileId;
    const openGif = vi
      .spyOn(gifFrames, "open")
      .mockRejectedValueOnce(new Error("NotFoundError"));
    const rereadFile = vi.fn(
      async () => new Blob([GIF_BYTES], { type: MIME_TYPES.gif }),
    );

    await setupImageTest([DEER_IMAGE_DIMENSIONS], {
      generateIdForFile: async () => gifFileId,
      rereadFile,
    });
    await API.drop([
      {
        kind: "file",
        file: new File([GIF_BYTES], "a.gif", { type: MIME_TYPES.gif }),
      },
    ]);

    await waitFor(() => {
      expect(h.app.imageCache.get(gifFileId)?.gifDecodeStatus).toBe("success");
    });
    expect(rereadFile).toHaveBeenCalledTimes(1);
    openGif.mockRestore();
  });

  it("MyOC regression: loads deferred GIFs from view mode without selection", async () => {
    const gifFileId = "large-gif-file-id" as FileId;

    await setupImageTest(
      [DEER_IMAGE_DIMENSIONS, DEER_IMAGE_DIMENSIONS, DEER_IMAGE_DIMENSIONS],
      {
        generateIdForFile: async () => gifFileId,
        imageOptions: { gifAutoDecodeMaxFileSizeBytes: 1 },
      },
    );

    await API.drop([
      {
        kind: "file",
        file: new File([GIF_BYTES], "large.gif", {
          type: MIME_TYPES.gif,
        }),
      },
    ]);

    await waitFor(() => {
      expect(h.app.imageCache.get(gifFileId)?.gifDecodeStatus).toBe("deferred");
    });

    expect(h.app.imageCache.get(gifFileId)?.gif).toBeUndefined();
    expect(h.app.imageCache.get(gifFileId)?.gif).toBeUndefined();
    expect(h.elements[0]).toEqual(
      expect.objectContaining({
        fileId: gifFileId,
        gifPlayback: {
          frameIndex: 0,
          speed: 1,
          playing: true,
        },
      }),
    );

    API.clearSelection();
    // a button shows only on an image in the view
    API.setAppState({ viewModeEnabled: true, width: 1200, height: 900 });

    await waitFor(() => {
      expect(
        screen.getByRole("button", { name: "Load Large GIF" }),
      ).toBeInTheDocument();
    });

    expect(h.app.imageCache.get(gifFileId)?.gif).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Load Large GIF" }));

    await waitFor(() => {
      expect(h.app.imageCache.get(gifFileId)?.gifDecodeStatus).toBe("success");
    });
  });

  it("MyOC regression: manually loads a deferred GIF", async () => {
    const gifFileId = "manual-large-gif-file-id" as FileId;

    await setupImageTest(
      [DEER_IMAGE_DIMENSIONS, DEER_IMAGE_DIMENSIONS, DEER_IMAGE_DIMENSIONS],
      {
        generateIdForFile: async () => gifFileId,
        imageOptions: { gifAutoDecodeMaxFileSizeBytes: 1 },
      },
    );

    await API.drop([
      {
        kind: "file",
        file: new File([GIF_BYTES], "large.gif", {
          type: MIME_TYPES.gif,
        }),
      },
    ]);

    await waitFor(() => {
      expect(h.app.imageCache.get(gifFileId)?.gifDecodeStatus).toBe("deferred");
    });

    await act(async () => {
      await h.app.loadDeferredGif(gifFileId);
    });

    await waitFor(() => {
      expect(h.app.imageCache.get(gifFileId)?.gifDecodeStatus).toBe("success");
    });

    expect(h.app.imageCache.get(gifFileId)?.gif?.frames).toHaveLength(2);
  });

  it.each([
    ["decodes the bytes of the host", "success"],
    ["keeps the still image when the bytes are gone", "deferred"],
  ])(
    "MyOC regression: a deferred GIF whose Blob cannot be read %s",
    async (_, status) => {
      const gifFileId = "moved-gif-file-id" as FileId;
      const rereadFile = vi.fn(async () =>
        status === "success"
          ? new Blob([GIF_BYTES], { type: MIME_TYPES.gif })
          : null,
      );
      await setupImageTest(
        [DEER_IMAGE_DIMENSIONS, DEER_IMAGE_DIMENSIONS, DEER_IMAGE_DIMENSIONS],
        {
          generateIdForFile: async () => gifFileId,
          imageOptions: { gifAutoDecodeMaxFileSizeBytes: 1 },
          rereadFile,
        },
      );
      await API.drop([
        {
          kind: "file",
          file: new File([GIF_BYTES], "a.gif", { type: MIME_TYPES.gif }),
        },
      ]);
      await waitFor(() => {
        expect(h.app.imageCache.get(gifFileId)?.gifDecodeStatus).toBe(
          "deferred",
        );
      });
      const { blob } = h.app.files[gifFileId];
      for (const method of ["slice", "arrayBuffer"]) {
        Object.defineProperty(blob, method, {
          value: () => {
            throw new Error("NotFoundError");
          },
        });
      }

      const stillImage = h.app.imageCache.get(gifFileId)?.image;

      await act(async () => {
        await h.app.loadDeferredGif(gifFileId);
      });

      expect(rereadFile).toHaveBeenCalledTimes(1);
      expect(h.app.imageCache.get(gifFileId)?.gifDecodeStatus).toBe(status);
      if (status === "deferred") {
        expect(h.app.imageCache.get(gifFileId)?.image).toBe(stillImage);
      }
    },
  );

  it("MyOC regression: GIF playback controls emit document changes without creating undo history entries", async () => {
    const gifFileId = "gif-history-file-id" as FileId;

    await setupImageTest([DEER_IMAGE_DIMENSIONS, DEER_IMAGE_DIMENSIONS], {
      generateIdForFile: async () => gifFileId,
    });

    await API.drop([
      {
        kind: "file",
        file: new File([GIF_BYTES], "animated.gif", {
          type: MIME_TYPES.gif,
        }),
      },
    ]);

    await waitFor(() => {
      expect(h.app.imageCache.get(gifFileId)?.gifDecodeStatus).toBe("success");
    });

    API.setSelectedElements([h.elements[0] as NonDeletedExcalidrawElement]);

    const undoStackSize = API.getUndoStack().length;
    const onChange = vi.fn();
    const unsubscribeChange = h.app.api.onChange(onChange);

    fireEvent.click(screen.getByTitle("Pause"));

    expect(API.getUndoStack()).toHaveLength(undoStackSize);
    expect(h.elements[0]).toEqual(
      expect.objectContaining({
        gifPlayback: expect.objectContaining({ playing: false }),
      }),
    );
    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            gifPlayback: expect.objectContaining({ playing: false }),
          }),
        ]),
        expect.anything(),
        expect.anything(),
      );
    });
    onChange.mockClear();

    fireEvent.click(screen.getByTitle("Next frame"));

    expect(API.getUndoStack()).toHaveLength(undoStackSize);
    expect(h.elements[0]).toEqual(
      expect.objectContaining({
        gifPlayback: expect.objectContaining({
          frameIndex: 1,
          playing: false,
        }),
      }),
    );
    await waitFor(() => {
      expect(onChange).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({
            gifPlayback: expect.objectContaining({
              frameIndex: 1,
              playing: false,
            }),
          }),
        ]),
        expect.anything(),
        expect.anything(),
      );
    });

    unsubscribeChange();
  });

  it("passes host-configured max image dimensions to the image compressor", async () => {
    const compressImageFile = vi.fn(async (file: File) => file);
    await setupImageTest([DEER_IMAGE_DIMENSIONS], {
      compressImageFile,
      imageOptions: { maxWidthOrHeight: 2048 },
    });
    h.state.dontResizeLimitMBs = 0;

    await API.drop([
      { kind: "file", file: await API.loadFile("./fixtures/deer.png") },
    ]);

    await waitFor(() => {
      expect(compressImageFile).toHaveBeenCalledWith(expect.any(File), {
        maxWidthOrHeight: 2048,
      });
    });
    expect(blobModule.resizeImageFile).not.toHaveBeenCalled();
  });

  it("enforces host-configured max image file size", async () => {
    await setupImageTest([DEER_IMAGE_DIMENSIONS], {
      imageOptions: { maxFileSizeBytes: 1024 * 1024 },
    });

    await API.drop([
      {
        kind: "file",
        file: new File([new Uint8Array(2 * 1024 * 1024)], "image.png", {
          type: MIME_TYPES.png,
        }),
      },
    ]);

    await waitFor(() => {
      expect(h.state.errorMessage).toBe(
        "File is too big. Maximum allowed size is 1MB.",
      );
    });
  });

  describe("MyOC regression: onBeforeInsertFiles", () => {
    type InsertBy = (files: File[]) => Promise<void> | void;

    const insertBy: Record<"drop" | "paste" | "imageTool" | "api", InsertBy> = {
      drop: (files) => API.drop(files.map((file) => ({ kind: "file", file }))),
      paste: (files) => {
        document.dispatchEvent(createPasteEvent({ files }));
      },
      imageTool: (files) => {
        vi.spyOn(filesystemModule, "fileOpen").mockImplementation(
          async () => files as any,
        );
        UI.clickExtraTool("image");
      },
      api: async (files) => {
        await act(async () => {
          await h.app.api.addImageElementsToScene(
            files.map((file) => ({ file, customData: {} })),
            100,
            100,
          );
        });
      },
    };

    const setupHook = async (
      onBeforeInsertFiles?: ExcalidrawProps["onBeforeInsertFiles"],
    ) => {
      const generateIdForFile = vi.fn(async (file: File) => `id-${file.name}`);
      await setupImageTest([DEER_IMAGE_DIMENSIONS, SMILEY_IMAGE_DIMENSIONS], {
        generateIdForFile,
        onBeforeInsertFiles,
      });
      const files = await Promise.all([
        API.loadFile("./fixtures/deer.png"),
        API.loadFile("./fixtures/smiley.png"),
      ]);
      return { generateIdForFile, files };
    };

    const flush = () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });

    it.each(Object.keys(insertBy) as (keyof typeof insertBy)[])(
      "calls the hook from %s with the final file ids before it inserts",
      async (source) => {
        const onBeforeInsertFiles = vi.fn(async () => {
          // nothing is placed before the host answers
          expect(h.elements).toEqual([]);
          return true;
        });
        const { generateIdForFile, files } = await setupHook(
          onBeforeInsertFiles,
        );

        await insertBy[source](files);

        await waitFor(() => {
          expect(h.elements).toEqual([
            expect.objectContaining({
              ...INITIALIZED_IMAGE_PROPS,
              fileId: "id-deer.png",
            }),
            expect.objectContaining({
              ...INITIALIZED_IMAGE_PROPS,
              fileId: "id-smiley.png",
            }),
          ]);
        });
        expect(onBeforeInsertFiles).toHaveBeenCalledTimes(1);
        expect(onBeforeInsertFiles).toHaveBeenCalledWith({
          fileIds: ["id-deer.png", "id-smiley.png"],
          source,
          sceneX: expect.any(Number),
          sceneY: expect.any(Number),
        });
        // the ids are generated once, before the hook
        expect(generateIdForFile).toHaveBeenCalledTimes(2);
        expect(Object.keys(h.app.files).sort()).toEqual([
          "id-deer.png",
          "id-smiley.png",
        ]);
      },
    );

    it.each(Object.keys(insertBy) as (keyof typeof insertBy)[])(
      "a cancel from %s leaves no element, no file and no undo entry",
      async (source) => {
        const onBeforeInsertFiles = vi.fn(async () => false);
        const { files } = await setupHook(onBeforeInsertFiles);

        await insertBy[source](files);

        await waitFor(() => {
          expect(onBeforeInsertFiles).toHaveBeenCalledTimes(1);
        });
        await flush();

        expect(h.app.scene.getElementsIncludingDeleted()).toEqual([]);
        expect(h.app.files).toEqual({});
        expect(API.getUndoStack()).toHaveLength(0);
        if (source === "imageTool") {
          // reset as a cancelled file picker does
          expect(h.state.activeTool.type).toBe("selection");
        }
      },
    );

    it("a rejected hook cancels the insert", async () => {
      const onBeforeInsertFiles = vi.fn(async () => {
        throw new Error("host failed");
      });
      const consoleError = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});
      const { files } = await setupHook(onBeforeInsertFiles);

      await insertBy.drop(files);

      await waitFor(() => {
        expect(onBeforeInsertFiles).toHaveBeenCalledTimes(1);
      });
      await flush();

      expect(h.app.scene.getElementsIncludingDeleted()).toEqual([]);
      expect(h.app.files).toEqual({});
      expect(API.getUndoStack()).toHaveLength(0);
      consoleError.mockRestore();
    });

    it("an async hook that answers later inserts at the original scene position", async () => {
      let allow: (value: boolean) => void = () => {};
      const onBeforeInsertFiles = vi.fn(
        () =>
          new Promise<boolean>((resolve) => {
            allow = resolve;
          }),
      );
      await setupImageTest([DEER_IMAGE_DIMENSIONS], {
        generateIdForFile: async (file: File) => `id-${file.name}`,
        onBeforeInsertFiles,
      });

      await API.drop([
        { kind: "file", file: await API.loadFile("./fixtures/deer.png") },
      ]);
      await waitFor(() => {
        expect(onBeforeInsertFiles).toHaveBeenCalledTimes(1);
      });
      const [{ sceneX, sceneY }] = onBeforeInsertFiles.mock.calls[0] as any;
      await flush();
      expect(h.elements).toEqual([]);

      // the user pans while the host decides
      API.setAppState({ scrollX: h.state.scrollX + 500, scrollY: 300 });
      await act(async () => {
        allow(true);
      });

      await waitFor(() => {
        expect(h.elements).toEqual([
          expect.objectContaining({
            ...INITIALIZED_IMAGE_PROPS,
            ...DEER_IMAGE_DIMENSIONS,
            fileId: "id-deer.png",
          }),
        ]);
      });
      const [image] = h.elements;
      expect(image.x + image.width / 2).toBeCloseTo(sceneX);
      expect(image.y + image.height / 2).toBeCloseTo(sceneY);
      expect(API.getUndoStack()).toHaveLength(1);
    });

    describe("several images", () => {
      const gif = new File([GIF_BYTES], "animated.gif", {
        type: MIME_TYPES.gif,
      });
      const places = () =>
        h.elements.map(({ x, y, width, height }) => [x, y, width, height]);
      const thumbHashes = () =>
        h.elements.map((el) => (el as ExcalidrawImageElement).thumbHash);
      const areDeleted = () => h.elements.map(({ isDeleted }) => isDeleted);

      /** Holds the step after the insert. */
      const holdLoads = () => {
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        const app = h.app as any;
        const start = app.startInsertedImages;
        app.startInsertedImages = async (images: unknown) => {
          await start(images);
          await held;
        };
        return () => act(async () => release());
      };

      it("inserts them with their files in their final places, as one undo step, before they load", async () => {
        const { files } = await setupHook();
        const release = holdLoads();
        await insertBy.drop([gif, ...files]);
        await waitFor(() => expect(h.elements).toHaveLength(3));

        expect(API.getUndoStack()).toHaveLength(1);
        expect(Object.keys(h.app.api.getFiles())).toHaveLength(3);
        expect(h.elements).toEqual(
          ["animated.gif", "deer.png", "smiley.png"].map((fileName) =>
            expect.objectContaining({
              ...INITIALIZED_IMAGE_PROPS,
              fileId: `id-${fileName}`,
              fileName,
              status: "saved",
            }),
          ),
        );
        const before = places();

        await release();
        await waitFor(() =>
          expect(thumbHashes()).toEqual(Array(3).fill(expect.any(String))),
        );
        expect(places()).toEqual(before);
        expect(API.getUndoStack()).toHaveLength(1);
        // each file was loaded once, so no original is its own placeholder
        for (const entry of h.app.imageCache.values()) {
          expect(entry.placeholderImage).toBe(undefined);
        }
      });

      it("an undo during the load takes back all of them, and a redo shows them", async () => {
        const { files } = await setupHook();
        const release = holdLoads();
        await insertBy.drop([...files, gif]);
        await waitFor(() => expect(h.elements).toHaveLength(3));
        const before = places();

        Keyboard.undo();
        expect(areDeleted()).toEqual([true, true, true]);
        await release();
        await waitFor(() => expect(thumbHashes()).not.toContain(null));
        expect(areDeleted()).toEqual([true, true, true]);

        Keyboard.redo();
        expect(areDeleted()).toEqual([false, false, false]);
        expect(places()).toEqual(before);
        expect(API.getUndoStack()).toHaveLength(1);
      });

      it.each(["drag", "arrow key"])(
        "keeps a move with the %s during the load, and an undo step of it",
        async (kind) => {
          const { files } = await setupHook();
          const release = holdLoads();
          await insertBy.drop(files);
          await waitFor(() => expect(h.elements).toHaveLength(2));
          const [x, y, width, height] = places()[0];
          const { x: clientX, y: clientY } = sceneCoordsToViewportCoords(
            { sceneX: x + width / 2, sceneY: y + height / 2 },
            h.state,
          );
          const mouse = new Pointer("mouse");
          if (kind === "drag") {
            // the load ends in the middle of the drag
            mouse.downAt(clientX, clientY);
            mouse.moveTo(clientX + 40, clientY + 30);
          } else {
            Keyboard.keyPress(KEYS.ARROW_RIGHT);
          }
          const [movedX, movedY] = places()[0];
          expect(movedX).not.toBe(x);

          await release();
          await waitFor(() => expect(thumbHashes()).not.toContain(null));
          expect(places()[0]).toEqual([movedX, movedY, width, height]);
          if (kind === "drag") {
            mouse.moveTo(clientX + 100, clientY + 50);
            mouse.upAt(clientX + 100, clientY + 50);
            expect(places()[0]).toEqual([x + 100, y + 50, width, height]);
            Keyboard.undo();
            expect(places()[0]).toEqual([x, y, width, height]);
          } else {
            // the snapshot does not have the move yet: the next undo step takes it
            const inSnapshot = h.store.snapshot.elements.get(h.elements[0].id)!;
            expect(inSnapshot.x).toBe(x);
          }
        },
      );

      it("removes images that do not load, reports them, and loads the file again for a new insert", async () => {
        const { files } = await setupHook();
        const release = holdLoads();
        const brokenGif = new File(["malformed-gif"], "broken.gif", {
          type: MIME_TYPES.gif,
        });
        await insertBy.drop([brokenGif, ...files]);
        await waitFor(() => expect(h.elements).toHaveLength(3));
        await release();

        await waitFor(() => expect(areDeleted()).toEqual([true, false, false]));
        expect(h.state.errorMessage).toBeTruthy();
        expect(h.app.imageCache.has("id-broken.gif" as FileId)).toBe(false);
        expect(thumbHashes().slice(1)).not.toContain(null);
        Keyboard.undo();
        expect(areDeleted()).toEqual([true, true, true]);
      });

      it("keeps an image whose thumbHash cannot be made", async () => {
        const { files } = await setupHook();
        const release = holdLoads();
        await insertBy.drop(files);
        await waitFor(() => expect(h.elements).toHaveLength(2));
        const versions = h.elements.map(({ version }) => version);
        vi.spyOn(
          CanvasRenderingContext2D.prototype,
          "getImageData",
        ).mockImplementation(() => {
          throw new Error("tainted");
        });
        vi.spyOn(console, "error").mockImplementation(() => {});
        await release();
        await flush();
        expect(areDeleted()).toEqual([false, false]);
        expect(h.state.errorMessage).toBeFalsy();
        expect(h.elements.map(({ version }) => version)).toEqual(versions);
        vi.restoreAllMocks();
      });

      it("keeps a change of the host at the end of the load out of the undo steps", async () => {
        const { files } = await setupHook();
        await insertBy.drop(files);
        await waitFor(() => expect(h.elements).toHaveLength(2));
        await waitFor(() => expect(thumbHashes()).not.toContain(null));
        const images = [...h.elements] as any[];
        await act(async () => {
          // the host moves an image, and React has not committed that yet
          h.app.updateScene({
            elements: h.elements.map((el, index) =>
              index ? el : newElementWith(el, { x: el.x + 500 }),
            ),
            captureUpdate: CaptureUpdateAction.NEVER,
          });
          await (h.app as any).finishInsertedImages(images);
        });
        const [{ id, x, version, versionNonce }] = h.elements;
        expect(h.store.snapshot.elements.get(id)).toEqual(
          expect.objectContaining({ x, version, versionNonce }),
        );
      });

      it("does not insert after the editor has closed", async () => {
        const { files } = await setupHook();
        let answer = (_: boolean) => {};
        const { app } = h;
        const confirm = vi
          .spyOn(app as any, "confirmInsertFiles")
          .mockImplementation(
            () => new Promise<boolean>((resolve) => (answer = resolve)),
          );
        const inserted = app.insertImages(files, 0, 0);
        await waitFor(() => expect(confirm).toHaveBeenCalled());
        unmountComponent();
        answer(true);
        expect(await inserted).toBe(false);
        expect(Object.keys(app.files)).toHaveLength(0);
      });
    });

    it("with no hook, inserts as before with the generated ids", async () => {
      const { generateIdForFile, files } = await setupHook();

      await insertBy.drop(files);

      await waitFor(() => {
        expect(h.elements).toEqual([
          expect.objectContaining({
            ...INITIALIZED_IMAGE_PROPS,
            fileId: "id-deer.png",
          }),
          expect.objectContaining({
            ...INITIALIZED_IMAGE_PROPS,
            fileId: "id-smiley.png",
          }),
        ]);
      });
      expect(generateIdForFile).toHaveBeenCalledTimes(2);
    });

    const imageElementWithFile = async (fileId: string) => {
      const image = API.createElement({
        type: "image",
        fileId: fileId as FileId,
        status: "saved",
        width: DEER_IMAGE_DIMENSIONS.width,
        height: DEER_IMAGE_DIMENSIONS.height,
      });
      const files: BinaryFiles = {
        [fileId]: {
          id: fileId as FileId,
          mimeType: MIME_TYPES.png,
          fileName: "deer.png",
          dataURL: await blobModule.getDataURL(
            await API.loadFile("./fixtures/deer.png"),
          ),
          created: Date.now(),
        },
      };
      return { image, files };
    };

    const shiftDrop = (file: File, clientX = 200, clientY = 200) => {
      const event = new h.app.ownerWindow.MouseEvent("drop", {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
        shiftKey: true,
      });
      Object.defineProperty(event, "dataTransfer", {
        value: {
          dropEffect: "none",
          types: ["Files"],
          files: [file],
          items: [{ kind: "file", type: file.type, getAsFile: () => file }],
        },
      });
      fireEvent(GlobalTestState.interactiveCanvas, event);
    };

    it.each([true, false])(
      "asks before a library insert with images (answer %s)",
      async (answer) => {
        const onBeforeInsertFiles = vi.fn(async () => answer);
        await setupImageTest([DEER_IMAGE_DIMENSIONS], { onBeforeInsertFiles });
        const { image } = await imageElementWithFile("library-image");

        act(() => {
          h.app.onInsertElements([image]);
        });

        await waitFor(() => {
          expect(onBeforeInsertFiles).toHaveBeenCalledTimes(1);
        });
        expect(onBeforeInsertFiles).toHaveBeenCalledWith({
          fileIds: ["library-image"],
          source: "library",
          sceneX: expect.any(Number),
          sceneY: expect.any(Number),
        });
        await flush();

        if (answer) {
          expect(h.elements).toEqual([
            expect.objectContaining({ type: "image", fileId: "library-image" }),
          ]);
        } else {
          expect(h.app.scene.getElementsIncludingDeleted()).toEqual([]);
          expect(API.getUndoStack()).toHaveLength(0);
        }
      },
    );

    describe("in view mode", () => {
      const insertInViewMode: Record<"drop" | "paste", InsertBy> = {
        drop: insertBy.drop,
        paste: insertBy.paste,
      };

      const viewModeCases: [keyof typeof insertInViewMode, boolean][] = [
        ["drop", true],
        ["drop", false],
        ["paste", true],
        ["paste", false],
      ];

      it.each(viewModeCases)(
        "a %s in view mode leaves view mode only when the hook allows it (answer %s)",
        async (source, answer) => {
          const onBeforeInsertFiles = vi.fn(async () => {
            // still in view mode while the host decides
            expect(h.state.viewModeEnabled).toBe(true);
            return answer;
          });
          const { files } = await setupHook(onBeforeInsertFiles);
          API.setAppState({ viewModeEnabled: true });

          await insertInViewMode[source]([files[0]]);

          await waitFor(() => {
            expect(onBeforeInsertFiles).toHaveBeenCalledTimes(1);
          });
          expect(onBeforeInsertFiles).toHaveBeenCalledWith(
            expect.objectContaining({ fileIds: ["id-deer.png"], source }),
          );

          if (answer) {
            await waitFor(() => {
              expect(h.elements).toEqual([
                expect.objectContaining({
                  ...INITIALIZED_IMAGE_PROPS,
                  fileId: "id-deer.png",
                }),
              ]);
            });
            expect(h.state.viewModeEnabled).toBe(false);
          } else {
            await flush();
            expect(h.state.viewModeEnabled).toBe(true);
            expect(h.app.scene.getElementsIncludingDeleted()).toEqual([]);
            expect(h.app.files).toEqual({});
          }
        },
      );
    });

    it("a spreadsheet paste in view mode leaves view mode and opens the charts dialog", async () => {
      const onBeforeInsertFiles = vi.fn(async () => true);
      const { files } = await setupHook(onBeforeInsertFiles);
      API.setAppState({ viewModeEnabled: true });

      // spreadsheet apps put an image of the cells next to the TSV
      document.dispatchEvent(
        createPasteEvent({
          types: { "text/plain": "time\tvalue\n1\t10\n2\t20\n3\t30" },
          files: [files[0]],
        }),
      );

      await waitFor(() => {
        expect(h.state.openDialog?.name).toBe("charts");
      });
      expect(h.state.viewModeEnabled).toBe(false);
      expect(h.elements).toEqual([]);
    });

    it("asks before a paste of SVG code, with the id of the normalized SVG file", async () => {
      // jsdom's Blob has no text(); the SVG normalization reads it
      const blobText = Object.getOwnPropertyDescriptor(Blob.prototype, "text");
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

      try {
        const onBeforeInsertFiles = vi.fn(async () => true);
        const generateIdForFile = vi.fn(async () => "svg-id");
        await setupImageTest([DEER_IMAGE_DIMENSIONS], {
          generateIdForFile,
          onBeforeInsertFiles,
        });

        document.dispatchEvent(
          createPasteEvent({
            types: {
              "text/plain":
                '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>',
            },
          }),
        );

        await waitFor(() => {
          expect(h.elements).toEqual([
            expect.objectContaining({ type: "image", fileId: "svg-id" }),
          ]);
        });
        expect(onBeforeInsertFiles).toHaveBeenCalledWith(
          expect.objectContaining({ fileIds: ["svg-id"], source: "paste" }),
        );
        expect(generateIdForFile).toHaveBeenCalledTimes(1);
        expect(generateIdForFile).toHaveBeenCalledWith(
          expect.objectContaining({ type: MIME_TYPES.svg }),
        );
      } finally {
        if (blobText) {
          Object.defineProperty(Blob.prototype, "text", blobText);
        } else {
          Reflect.deleteProperty(Blob.prototype, "text");
        }
      }
    });

    it.each([true, false])(
      "asks before a paste of image URLs in mixed content (answer %s)",
      async (answer) => {
        const deer = await API.loadFile("./fixtures/deer.png");
        const fetchMock = vi.fn(async () => ({
          ok: true,
          blob: async () => deer,
        }));
        vi.stubGlobal("fetch", fetchMock);
        const onBeforeInsertFiles = vi.fn(async () => answer);
        await setupImageTest([DEER_IMAGE_DIMENSIONS], {
          generateIdForFile: async () => "url-image-id",
          onBeforeInsertFiles,
        });

        document.dispatchEvent(
          createPasteEvent({
            types: {
              "text/html": '<img src="https://example.com/deer.png" />',
            },
          }),
        );

        await waitFor(() => {
          expect(onBeforeInsertFiles).toHaveBeenCalledTimes(1);
        });
        expect(fetchMock).toHaveBeenCalledWith("https://example.com/deer.png");
        expect(onBeforeInsertFiles).toHaveBeenCalledWith(
          expect.objectContaining({
            fileIds: ["url-image-id"],
            source: "paste",
          }),
        );

        if (answer) {
          await waitFor(() => {
            expect(h.elements).toEqual([
              expect.objectContaining({
                ...INITIALIZED_IMAGE_PROPS,
                fileId: "url-image-id",
              }),
            ]);
          });
        } else {
          await flush();
          expect(h.app.scene.getElementsIncludingDeleted()).toEqual([]);
          expect(h.app.files).toEqual({});
        }
      },
    );

    it.each([true, false])(
      "MyOC regression: a Shift-drop of a PNG with an embedded scene asks to insert the PNG, not the scene (answer %s)",
      async (answer) => {
        const onBeforeInsertFiles = vi.fn(async () => answer);
        await setupImageTest([DEER_IMAGE_DIMENSIONS], { onBeforeInsertFiles });
        const { image, files } = await imageElementWithFile("embedded-image");
        const pngFile = new h.app.ownerWindow.File(
          [
            await encodePngMetadata({
              blob: await API.loadFile("./fixtures/smiley.png"),
              metadata: serializeAsJSON([image], h.state, files, "local"),
            }),
          ],
          "scene.png",
          { type: MIME_TYPES.png },
        );

        shiftDrop(pngFile);

        await waitFor(() => {
          expect(onBeforeInsertFiles).toHaveBeenCalledTimes(1);
        });
        expect(onBeforeInsertFiles).toHaveBeenCalledWith(
          expect.objectContaining({ source: "drop" }),
        );
        expect(onBeforeInsertFiles).not.toHaveBeenCalledWith(
          expect.objectContaining({ fileIds: ["embedded-image"] }),
        );
        await flush();

        if (answer) {
          await waitFor(() => {
            expect(h.elements).toEqual([
              expect.objectContaining({ type: "image" }),
            ]);
          });
          expect(h.elements[0]).not.toEqual(
            expect.objectContaining({ fileId: "embedded-image" }),
          );
        } else {
          expect(h.app.scene.getElementsIncludingDeleted()).toEqual([]);
          expect(h.app.files).toEqual({});
          expect(API.getUndoStack()).toHaveLength(0);
        }
      },
    );

    it("without generateIdForFile, the hook gets the generateIdFromFile id of the compressed file", async () => {
      // the real id function (the suite stubs it with random ids)
      vi.mocked(blobModule.generateIdFromFile).mockImplementation(
        realGenerateIdFromFile,
      );
      // jsdom's FileReader ArrayBuffers are not accepted by Node's
      // SubtleCrypto; copy the bytes first
      const digest = webcrypto.subtle.digest.bind(webcrypto.subtle);
      const digestSpy = vi
        .spyOn(window.crypto.subtle, "digest")
        .mockImplementation((algorithm, data) =>
          digest(
            algorithm as string,
            Uint8Array.from(new Uint8Array(data as ArrayBuffer)),
          ),
        );
      const compressedFile = new File(["compressed"], "compressed.png", {
        type: MIME_TYPES.png,
      });
      const onBeforeInsertFiles = vi.fn(async () => true);
      await setupImageTest([DEER_IMAGE_DIMENSIONS], {
        compressImageFile: async () => compressedFile,
        onBeforeInsertFiles,
      });
      const expectedId = createHash("sha1").update("compressed").digest("hex");

      await API.drop([
        { kind: "file", file: await API.loadFile("./fixtures/deer.png") },
      ]);

      await waitFor(() => {
        expect(h.elements).toEqual([
          expect.objectContaining({ type: "image", fileId: expectedId }),
        ]);
      });
      expect(onBeforeInsertFiles).toHaveBeenCalledWith(
        expect.objectContaining({ fileIds: [expectedId], source: "drop" }),
      );
      digestSpy.mockRestore();
    });

    it("addImageElementsToScene resolves to the insert result", async () => {
      const answers = [false, true];
      const onBeforeInsertFiles = vi.fn(async () => answers.shift()!);
      const { files } = await setupHook(onBeforeInsertFiles);

      let results: boolean[] = [];
      await act(async () => {
        results = [
          await h.app.api.addImageElementsToScene(
            [{ file: files[0], customData: {} }],
            100,
            100,
          ),
          await h.app.api.addImageElementsToScene(
            [{ file: files[0], customData: {} }],
            100,
            100,
          ),
        ];
      });

      expect(results).toEqual([false, true]);
    });

    it("inserts library elements without images at once, with no hook call", async () => {
      const onBeforeInsertFiles = vi.fn(async () => false);
      await setupImageTest([], { onBeforeInsertFiles });

      act(() => {
        h.app.onInsertElements([API.createElement({ type: "rectangle" })]);
      });

      expect(h.elements).toEqual([
        expect.objectContaining({ type: "rectangle" }),
      ]);
      expect(onBeforeInsertFiles).not.toHaveBeenCalled();
    });
  });
});

describe("renderImageErrorIcon", () => {
  const draw = (zoom: number, style: Record<string, string>) => {
    const draws: Array<{ call: string; shadowColor: string }> = [];
    const context = {
      shadowColor: "",
      shadowBlur: 0,
      shadowOffsetX: 0,
      shadowOffsetY: 0,
      strokeStyle: "",
      fillStyle: "",
      lineWidth: 0,
      lineCap: "",
      font: "",
      textAlign: "",
      textBaseline: "",
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      arc: vi.fn(),
    } as Record<string, any>;
    for (const call of ["stroke", "fill", "fillText"]) {
      context[call] = vi.fn(() => {
        draws.push({ call, shadowColor: context.shadowColor });
      });
    }
    renderImageErrorIcon(
      context as unknown as CanvasRenderingContext2D,
      50,
      50,
      20,
      { zoom: { value: zoom } } as any,
      style,
    );
    const count = (call: string) => draws.filter((d) => d.call === call).length;
    return { context, draws, count };
  };

  it.each([0.1, 1, 5.6])(
    "MyOC: draws a dark halo with a screen-pixel blur at zoom %s",
    (zoom) => {
      const { context, draws } = draw(zoom, { text: "Image not found" });

      for (const d of draws) {
        expect(d.shadowColor).toMatch(/^rgba\(0, 0, 0,/);
      }
      expect(context.shadowBlur).toBe(8 * (window.devicePixelRatio || 1));
      expect(context.strokeStyle).toBe("#e03131");
    },
  );

  it("MyOC: draws the icon and text in two passes to stack the halo", () => {
    const { count } = draw(1, { text: "Image not found" });

    expect(count("stroke")).toBe(4);
    expect(count("fillText")).toBe(2);
    expect(count("fill")).toBe(2);
  });

  it("MyOC: fills the background once when it is set", () => {
    const { count } = draw(1, { backgroundColor: "#fff" });

    expect(count("fill")).toBe(3);
    expect(count("fillText")).toBe(0);
  });
});

describe("MyOC regression: image status overlay occlusion", () => {
  const clips = (
    elements: NonDeletedExcalidrawElement[],
    imageIndex: number,
  ) => {
    const elementsMap = new Map(elements.map((el) => [el.id, el]));
    const context = {
      beginPath: vi.fn(),
      rect: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      ellipse: vi.fn(),
      closePath: vi.fn(),
      clip: vi.fn(),
    };
    clipOutOccludersAbove(
      context as unknown as CanvasRenderingContext2D,
      elements[imageIndex],
      imageIndex,
      getImageOverlayOccluders(elements, elementsMap as any),
      elementsMap as any,
      { scrollX: 0, scrollY: 0, zoom: { value: 1 } } as any,
    );
    return context.clip.mock.calls.length;
  };

  const image = (x: number, y: number, opacity = 100) =>
    API.createElement({
      type: "image",
      x,
      y,
      width: 100,
      height: 100,
      opacity,
    });

  it("hides the overlay under images stacked above", () => {
    expect(clips([image(0, 0), image(50, 50)], 0)).toBe(1);
  });

  it("keeps the overlay of the topmost or uncovered image", () => {
    expect(clips([image(0, 0), image(50, 50)], 1)).toBe(0);
    expect(clips([image(0, 0), image(500, 500)], 0)).toBe(0);
    expect(clips([image(0, 0), image(50, 50, 50)], 0)).toBe(0);
  });

  it("only treats opaque shapes as covering", () => {
    const shape = (backgroundColor: string, opacity = 100) =>
      API.createElement({
        type: "rectangle",
        x: 20,
        y: 20,
        width: 50,
        height: 50,
        fillStyle: "solid",
        backgroundColor,
        opacity,
      });
    expect(clips([image(0, 0), shape("#ffffff")], 0)).toBe(1);
    expect(clips([image(0, 0), shape("transparent")], 0)).toBe(0);
    expect(clips([image(0, 0), shape("#ffffff", 50)], 0)).toBe(0);
  });
});
