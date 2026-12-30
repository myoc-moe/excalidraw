import { MIME_TYPES } from "@excalidraw/common";
import { fireEvent, screen } from "@testing-library/react";
import { vi } from "vitest";

import type { FileId } from "@excalidraw/element/types";

import { Excalidraw } from "../index";

import { API } from "./helpers/api";
import {
  act,
  mockBoundingClientRect,
  render,
  restoreOriginalGetBoundingClientRect,
} from "./test-utils";

const { h } = window;

const PHOTO = "photo" as FileId;

const setup = async () => {
  await render(<Excalidraw handleKeyboardGlobally={true} />);
  API.setElements([
    API.createElement({
      type: "image",
      id: "photo-el",
      fileId: PHOTO,
      x: 200,
      y: 300,
      width: 300,
      height: 200,
      status: "saved",
    } as any),
  ]);
};

const offer = (onClick = vi.fn()) => {
  act(() =>
    h.app.api.setDownloadOffer(PHOTO, {
      label: "6.2 MB",
      name: "Download photo.jpg, 6.2 MB",
      onClick,
    }),
  );
  return onClick;
};

const button = () =>
  screen.queryByRole("button", { name: "Download photo.jpg, 6.2 MB" });

describe("the download button of an image", () => {
  beforeAll(() => {
    mockBoundingClientRect({ width: 1200, height: 900 });
  });
  afterAll(() => {
    restoreOriginalGetBoundingClientRect();
  });

  it("shows the label, and gives the file id to the host", async () => {
    await setup();
    expect(button()).toBe(null);
    const onClick = offer();
    expect(button()!.textContent).toBe("6.2 MB");
    fireEvent.click(button()!);
    expect(onClick.mock.calls).toEqual([[PHOTO]]);
  });

  it("does not select or draw when it is pressed", async () => {
    await setup();
    offer();
    fireEvent.pointerDown(button()!);
    fireEvent.pointerUp(button()!);
    fireEvent.click(button()!);
    expect(h.state.selectedElementIds).toEqual({});
  });

  it("goes when the host takes the offer back, also after an upload badge", async () => {
    await setup();
    offer();
    act(() => {
      h.app.api.setUploadProgress(PHOTO, "pending");
      h.app.api.setUploadProgress(PHOTO, null);
    });
    expect(button()).not.toBe(null);
    act(() => h.app.api.setDownloadOffer(PHOTO, null));
    expect(button()).toBe(null);
  });

  it("hides during a download and after an error", async () => {
    await setup();
    offer();
    act(() => h.app.api.setDownloadProgress(PHOTO, 0.4));
    expect(button()).toBe(null);
    act(() => h.app.api.setDownloadProgress(PHOTO, null));
    expect(button()).not.toBe(null);
    act(() => h.app.api.setDownloadError(PHOTO, { text: "Failed" }));
    expect(button()).toBe(null);
    act(() => h.app.api.setDownloadError(PHOTO, null));
    expect(button()).not.toBe(null);
  });

  it("hides on a covered spoiler", async () => {
    await setup();
    offer();
    act(() => h.app.api.markFileSpoilered(PHOTO, true));
    expect(button()).toBe(null);
    act(() => h.app.api.setSpoileredFileVisibility(PHOTO, "shown"));
    expect(button()).not.toBe(null);
  });

  it("stacks with the Load Large GIF button in one group", async () => {
    await setup();
    act(() => {
      h.app.api.addFiles([
        {
          id: PHOTO,
          fileName: "a.gif",
          mimeType: MIME_TYPES.gif,
          dataURL: "data:image/gif;base64,AAAA" as any,
          created: Date.now(),
        },
      ]);
    });
    h.app.imageCache.set(PHOTO, {
      image: new Image(),
      mimeType: MIME_TYPES.gif,
      gifDecodeStatus: "deferred",
    });
    offer();
    const gif = screen.getByRole("button", { name: "Load Large GIF" });
    expect(gif.parentElement).toBe(button()!.parentElement);
    expect(gif.className).toBe(button()!.className);
  });
});
