import React from "react";

import { Excalidraw } from "../index";

import {
  fireEvent,
  mockBoundingClientRect,
  render,
  restoreOriginalGetBoundingClientRect,
} from "./test-utils";

const { h } = window;

const getTrigger = () =>
  document.querySelector<HTMLElement>("[data-testid='zoom-menu-trigger']")!;
const getMenu = () => document.querySelector<HTMLElement>(".zoom-menu");

describe("zoom menu", () => {
  beforeEach(() => {
    mockBoundingClientRect({
      top: 0,
      left: 0,
      bottom: 1080,
      right: 1920,
      width: 1920,
      height: 1080,
      x: 0,
      y: 0,
    });
  });

  afterEach(() => {
    restoreOriginalGetBoundingClientRect();
  });

  it("lists the zoom actions with their shortcuts, and runs the selected one", async () => {
    await render(<Excalidraw />);

    // MyOC regression: no minimap, and no minimap toggle next to the menu
    expect(document.querySelector("[data-testid='button-minimap']")).toBe(null);
    expect(document.querySelector(".minimap")).toBe(null);

    expect(getTrigger().textContent).toBe("100%");
    expect(getMenu()).toBe(null);

    fireEvent.click(getTrigger());
    expect(
      [...getMenu()!.querySelectorAll("button")].map((item) =>
        item.getAttribute("data-testid"),
      ),
    ).toEqual([
      "zoom-menu-zoomIn",
      "zoom-menu-zoomOut",
      "zoom-menu-zoomToFit",
      "zoom-menu-zoomToFitSelectionInViewport",
      "zoom-menu-resetZoom",
    ]);
    const getItemText = (name: string) =>
      getMenu()!.querySelector(`[data-testid='zoom-menu-${name}']`)!
        .textContent;
    // MyOC regression: number keys are reserved for the host, so the zoom
    // menu shows the user keymap (first key) and no Shift+digit
    expect(getItemText("zoomIn")).toBe("Zoom inCtrl++");
    expect(getItemText("zoomToFit")).toBe("Zoom to fit");
    expect(getItemText("zoomToFitSelectionInViewport")).toBe(
      "Zoom to selection",
    );
    expect(getItemText("resetZoom")).toBe("Reset zoomCtrl+0");

    fireEvent.click(
      getMenu()!.querySelector("[data-testid='zoom-menu-zoomIn']")!,
    );
    expect(h.state.zoom.value).toBeGreaterThan(1);
    expect(getTrigger().textContent).toBe("110%");
    expect(getMenu()).toBe(null);
  });

  it.each([["the reduced UI", { enabled: { zoom: true } }]] as const)(
    "is replaced by the zoom buttons (%s)",
    async (_, ui) => {
      await render(<Excalidraw ui={ui} />);

      expect(getTrigger()).toBe(null);
      const getResetButton = () =>
        document.querySelector<HTMLElement>(".reset-zoom-button")!;
      expect(getResetButton().textContent).toBe("100%");

      fireEvent.click(document.querySelector(".zoom-in-button")!);
      expect(getResetButton().textContent).toBe("110%");

      fireEvent.click(document.querySelector(".zoom-out-button")!);
      fireEvent.click(document.querySelector(".zoom-out-button")!);
      expect(getResetButton().textContent).toBe("90%");

      fireEvent.click(getResetButton());
      expect(h.state.zoom.value).toBe(1);
    },
  );
});
