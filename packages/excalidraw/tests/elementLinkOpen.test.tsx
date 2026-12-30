import { vi } from "vitest";

import { getElementAbsoluteCoords } from "@excalidraw/element";

import { Excalidraw } from "../index";
import { getLinkHandleFromCoords } from "../components/hyperlink/helpers";

import { API } from "./helpers/api";
import { Pointer, UI } from "./helpers/ui";
import { fireEvent, render, unmountComponent } from "./test-utils";

import type { MockInstance } from "vitest";
import type { ExcalidrawProps } from "../types";

type OnLinkOpen = NonNullable<ExcalidrawProps["onLinkOpen"]>;

describe("opening an element link", () => {
  const { h } = window;
  const mouse = new Pointer("mouse");

  let windowOpenSpy: MockInstance<typeof window.open>;

  beforeEach(() => {
    unmountComponent();
    mouse.reset();
    windowOpenSpy = vi.spyOn(window, "open").mockReturnValue(null);
  });

  afterEach(() => {
    windowOpenSpy.mockRestore();
  });

  const renderLinkedRect = async (link: string, onLinkOpen?: OnLinkOpen) => {
    await render(<Excalidraw onLinkOpen={onLinkOpen} />);
    const rect = API.createElement({
      type: "rectangle",
      x: 20,
      y: 20,
      width: 120,
      height: 90,
      backgroundColor: "red",
      fillStyle: "solid",
    });
    API.setElements([rect]);
    // `API.createElement` does not propagate `link`
    API.updateElement(rect, { link });
    return API.getElement(rect);
  };

  const clickLinkIcon = (
    rect: Awaited<ReturnType<typeof renderLinkedRect>>,
  ) => {
    const [x1, y1, x2, y2] = getElementAbsoluteCoords(
      rect,
      h.app.scene.getNonDeletedElementsMap(),
    );
    const [x, y, width, height] = getLinkHandleFromCoords(
      [x1, y1, x2, y2],
      rect.angle,
      h.state,
    );
    mouse.moveTo(x + width / 2, y + height / 2);
    mouse.clickAt(x + width / 2, y + height / 2);
  };

  const clickGoToLink = (modifiers: MouseEventInit = {}) => {
    mouse.rightClickAt(80, 65);
    fireEvent.click(
      UI.queryContextMenu()!.querySelector("[data-testid='goToLink']")!,
      modifiers,
    );
  };

  // A host shell such as Electron decides on the address that `open()` gets, so
  // the address must be there at that moment.
  it("the link icon opens an outside link with its address", async () => {
    const rect = await renderLinkedRect("https://example.com/page");

    clickLinkIcon(rect);

    expect(windowOpenSpy.mock.calls).toEqual([
      ["https://example.com/page", "_blank", "noopener"],
    ]);
  });

  it('"Go to link" opens an outside link with its address', async () => {
    await renderLinkedRect("https://example.com/page");

    clickGoToLink();

    expect(windowOpenSpy.mock.calls).toEqual([
      ["https://example.com/page", "_blank", "noopener"],
    ]);
  });

  it("opens a link to the same origin in place", async () => {
    const link = `${window.location.origin}/page`;
    await renderLinkedRect(link);

    clickGoToLink();

    expect(windowOpenSpy.mock.calls).toEqual([[link, "_self"]]);
  });

  it('"Go to link" gives the host the link and the click', async () => {
    const onLinkOpen = vi.fn<OnLinkOpen>();
    const rect = await renderLinkedRect("https://example.com/page", onLinkOpen);

    clickGoToLink({ ctrlKey: true });

    expect(onLinkOpen).toHaveBeenCalledTimes(1);
    const [element, event] = onLinkOpen.mock.calls[0];
    expect(element).toMatchObject({
      id: rect.id,
      link: "https://example.com/page",
    });
    expect(event.detail.nativeEvent).toBeInstanceOf(MouseEvent);
    expect(event.detail.nativeEvent.ctrlKey).toBe(true);
    expect(windowOpenSpy).toHaveBeenCalledTimes(1);
  });

  it('"Go to link" opens nothing when the host prevents the default', async () => {
    const onLinkOpen = vi.fn<OnLinkOpen>((_element, event) =>
      event.preventDefault(),
    );
    await renderLinkedRect("https://example.com/page", onLinkOpen);

    clickGoToLink();

    expect(onLinkOpen).toHaveBeenCalledTimes(1);
    expect(windowOpenSpy).not.toHaveBeenCalled();
  });
});
