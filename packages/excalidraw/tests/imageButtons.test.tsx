import { MIME_TYPES } from "@excalidraw/common";
import { fireEvent, screen, waitFor } from "@testing-library/react";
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

const setup = async (hostBottomInset?: number) => {
  await render(
    <Excalidraw
      handleKeyboardGlobally={true}
      hostBottomInset={hostBottomInset}
    />,
  );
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
    expect(h.elements.length).toBe(1);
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

  it("lets the wheel pan and zoom the canvas over it, also over its icon", async () => {
    await setup();
    offer();
    const { scrollY } = h.state;
    fireEvent.wheel(button()!, { deltaY: 40 });
    fireEvent.wheel(button()!.querySelector("svg")!, { deltaY: 40 });
    await waitFor(() => expect(h.state.scrollY).toBeLessThan(scrollY - 40));
    fireEvent.wheel(button()!, { deltaY: -40, ctrlKey: true });
    await waitFor(() => expect(h.state.zoom.value).toBeGreaterThan(1));
  });

  it("has the size for a finger on a phone before the first touch", async () => {
    await setup();
    offer();
    expect(button()!.style.height).toBe("30px");
    const { userAgent } = h.app.editorInterface;
    h.app.editorInterface = {
      ...h.app.editorInterface,
      userAgent: { ...userAgent, isMobileDevice: true },
    };
    act(() => h.app.setState({ scrollX: 1 }));
    expect(button()!.style.height).toBe("44px");
  });

  it("opens the menu of the image on a right click", async () => {
    await setup();
    offer();
    fireEvent.contextMenu(button()!, { button: 2, clientX: 480, clientY: 480 });
    expect(h.state.contextMenu).not.toBe(null);
    expect(h.state.selectedElementIds).toEqual({ "photo-el": true });
  });

  it("goes to the corner of the part that its frame shows", async () => {
    await setup();
    const [image] = h.elements;
    const frame = API.createElement({
      type: "frame",
      id: "frame",
      x: 100,
      y: 200,
      width: 300,
      height: 200,
    });
    API.setElements([{ ...image, frameId: "frame" } as any, frame]);
    offer();
    const { left, top } = button()!.parentElement!.style;
    const { offsetLeft, offsetTop, scrollX, scrollY } = h.state;
    expect(offsetLeft + offsetTop).toBe(0);
    expect(parseFloat(left)).toBe(400 + scrollX - 6);
    expect(parseFloat(top)).toBe(400 + scrollY - 6);
  });

  it("stays above the UI of the host at the bottom", async () => {
    // the view is 900 high, and the image ends at 500
    await setup(450);
    offer();
    expect(parseFloat(button()!.parentElement!.style.top)).toBe(900 - 450 - 6);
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
