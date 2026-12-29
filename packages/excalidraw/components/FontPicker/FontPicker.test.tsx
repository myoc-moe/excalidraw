import { FONT_FAMILY, KEYS, toGoogleFontFamily } from "@excalidraw/common";
import { vi } from "vitest";

import { Excalidraw, convertToExcalidrawElements } from "../../index";

import { API } from "../../tests/helpers/api";
import { Keyboard } from "../../tests/helpers/ui";
import { act, fireEvent, render, waitFor } from "../../tests/test-utils";

import type { GoogleFontsConfig } from "../../types";

const { h } = window;

(global as any).ResizeObserver =
  (global as any).ResizeObserver ||
  class ResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  };

describe("FontPicker", () => {
  it("should be able to open font picker", async () => {
    (global as any).ResizeObserver =
      (global as any).ResizeObserver ||
      class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };

    const { queryByTestId } = await render(
      <Excalidraw
        compressImageFile={async (file) => file}
        handleKeyboardGlobally={true}
      />,
    );

    Keyboard.keyPress(KEYS.T);

    const fontPickerTrigger = queryByTestId("font-family-show-fonts");

    expect(fontPickerTrigger).not.toBeNull();

    act(() => {
      fontPickerTrigger!.click();
    });
  });

  const sceneElements = (...families: string[]) =>
    convertToExcalidrawElements(
      families.map((family, index) => ({
        type: "text",
        text: `Text ${index}`,
        x: 0,
        y: index * 50,
        fontFamily: toGoogleFontFamily(family),
      })) as any,
    );

  const openPicker = async (
    googleFonts?: Partial<GoogleFontsConfig>,
    elements: ReturnType<typeof sceneElements> = [],
  ) => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockRejectedValue(new Error("offline"));
    vi.spyOn(console, "error").mockImplementation(() => {});

    const result = await render(
      <Excalidraw
        compressImageFile={async (file) => file}
        handleKeyboardGlobally={true}
        initialData={{ elements }}
        googleFonts={
          googleFonts && {
            libraryFonts: [],
            canApplyGoogleFonts: true,
            addToLibrary: "unavailable",
            ...googleFonts,
          }
        }
      />,
    );

    Keyboard.keyPress(KEYS.T);
    const trigger = result.queryByTestId("font-family-show-fonts");
    expect(trigger).not.toBeNull();
    await act(async () => {
      trigger!.click();
    });

    return { ...result, fetchMock };
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("shows the host upgrade action", async () => {
    const { queryByText } = await openPicker({
      upgradeAction: <button type="button">Upgrade for more fonts</button>,
    });

    expect(queryByText("Upgrade for more fonts")).not.toBeNull();
  });

  it("orders sections and keeps the host order of My fonts", async () => {
    const { container } = await openPicker(
      {
        libraryFonts: [
          { family: "Zebra Sans", weights: [400], enabled: true },
          { family: "Apple Serif", weights: [400], enabled: true },
        ],
      },
      sceneElements("Scene Font"),
    );

    await waitFor(() => {
      expect(
        Array.from(
          container.querySelectorAll(".dropdown-menu-group-title"),
        ).map((el) => el.textContent),
      ).toEqual(["In this scene", "My fonts", "Built-in"]);
    });

    const labels = Array.from(
      container.querySelectorAll("[data-testid^='font-picker-item-']"),
    ).map((el) => el.getAttribute("data-testid"));
    expect(labels.indexOf("font-picker-item-google:Scene Font")).toBe(0);
    expect(labels.indexOf("font-picker-item-google:Zebra Sans")).toBe(1);
    expect(labels.indexOf("font-picker-item-google:Apple Serif")).toBe(2);
  });

  it("keeps the buttons on hover, so that a click does not lose its button", async () => {
    const { getByTestId } = await openPicker();
    const nunito = getByTestId(`font-picker-item-${FONT_FAMILY.Nunito}`);
    const other = getByTestId(
      `font-picker-item-${FONT_FAMILY["Comic Shanns"]}`,
    );
    fireEvent.mouseDown(nunito);
    fireEvent.mouseMove(nunito);
    await waitFor(() =>
      expect(h.state.currentHoveredFontFamily).toBe(FONT_FAMILY.Nunito),
    );
    expect(getByTestId(nunito.dataset.testid!)).toBe(nunito);
    expect(getByTestId(other.dataset.testid!)).toBe(other);
    expect(nunito.className).toContain("hovered");

    fireEvent.click(nunito);
    await waitFor(() => expect(h.state.openPopup).toBe(null));
    expect(h.state.currentItemFontFamily).toBe(FONT_FAMILY.Nunito);
  });

  it("does not allow selecting disabled library fonts", async () => {
    const { queryByTestId } = await openPicker({
      libraryFonts: [
        { family: "Locked Font", weights: [400], enabled: false },
        { family: "Open Font", weights: [400], enabled: true },
      ],
    });

    expect(
      (
        queryByTestId(
          "font-picker-item-google:Locked Font",
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (queryByTestId("font-picker-item-google:Open Font") as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  });

  it("labels weighted scene fonts by family and weight with distinct test ids", async () => {
    const { queryByTestId, queryByText } = await openPicker(
      {
        libraryFonts: [{ family: "Montserrat", weights: [400], enabled: true }],
      },
      sceneElements("Montserrat@700"),
    );

    expect(
      queryByTestId("font-picker-item-google:Montserrat@700"),
    ).not.toBeNull();
    expect(queryByTestId("font-picker-item-google:Montserrat")).not.toBeNull();
    expect(queryByText("Montserrat 700")).not.toBeNull();
    expect(queryByText("Montserrat@700")).toBeNull();
  });

  it("shows the Add button for a scene font missing from the library", async () => {
    const onAddToLibrary = vi.fn();
    const { queryByTestId } = await openPicker(
      { addToLibrary: "available", onAddToLibrary },
      sceneElements("Scene Font"),
    );

    const add = queryByTestId("font-picker-add-google:Scene Font");
    expect(add).not.toBeNull();
    expect(add!.getAttribute("data-locked")).toBeNull();
    fireEvent.click(add!);
    expect(onAddToLibrary).toHaveBeenCalledWith("Scene Font");
  });

  it("shows a locked Add button that still calls onAddToLibrary", async () => {
    const onAddToLibrary = vi.fn();
    const { queryByTestId } = await openPicker(
      { addToLibrary: "locked", onAddToLibrary },
      sceneElements("Scene Font"),
    );

    const add = queryByTestId("font-picker-add-google:Scene Font");
    expect(add!.getAttribute("data-locked")).toBe("true");
    fireEvent.click(add!);
    expect(onAddToLibrary).toHaveBeenCalledWith("Scene Font");
  });

  it("hides the Add button when adding is unavailable or the font is in the library", async () => {
    const unavailable = await openPicker(
      { addToLibrary: "unavailable" },
      sceneElements("Scene Font"),
    );
    expect(
      unavailable.queryByTestId("font-picker-add-google:Scene Font"),
    ).toBeNull();
    unavailable.unmount();

    const inLibrary = await openPicker(
      {
        addToLibrary: "available",
        libraryFonts: [{ family: "Scene Font", weights: [400], enabled: true }],
      },
      sceneElements("Scene Font"),
    );
    expect(
      inLibrary.queryByTestId("font-picker-add-google:Scene Font"),
    ).toBeNull();
  });

  it("calls onBrowse from the Browse row and shows the empty prompt", async () => {
    const onBrowse = vi.fn();
    const { queryByTestId, queryByText } = await openPicker({ onBrowse });

    expect(queryByText(/font library is empty/i)).not.toBeNull();
    fireEvent.click(queryByTestId("font-picker-browse")!);
    expect(onBrowse).toHaveBeenCalledTimes(1);
  });

  it("does not show the empty prompt when the library has fonts", async () => {
    const { queryByText, queryByTestId } = await openPicker({
      onBrowse: () => {},
      libraryFonts: [{ family: "Open Font", weights: [400], enabled: true }],
    });

    expect(queryByTestId("font-picker-browse")).not.toBeNull();
    expect(queryByText(/font library is empty/i)).toBeNull();
  });

  it("does not let plans that cannot apply Google fonts select a scene Google font", async () => {
    const { queryByTestId } = await openPicker(
      { addToLibrary: "locked", canApplyGoogleFonts: false },
      sceneElements("Existing Google Font"),
    );
    const before = window.h.state.currentItemFontFamily;

    const item = queryByTestId(
      "font-picker-item-google:Existing Google Font",
    ) as HTMLButtonElement;
    expect(item).not.toBeNull();
    expect(item.disabled).toBe(true);
    fireEvent.click(item);
    expect(window.h.state.currentItemFontFamily).toBe(before);
  });

  it("lets plans that can apply Google fonts select a scene font outside the library", async () => {
    const { queryByTestId } = await openPicker(
      { addToLibrary: "available", canApplyGoogleFonts: true },
      sceneElements("Existing Google Font"),
    );

    const item = queryByTestId(
      "font-picker-item-google:Existing Google Font",
    ) as HTMLButtonElement;
    expect(item.disabled).toBe(false);
    fireEvent.click(item);
    // a pick is applied once the font is loaded, or failed to load as here
    await waitFor(() =>
      expect(window.h.state.currentItemFontFamily).toBe(
        toGoogleFontFamily("Existing Google Font"),
      ),
    );
  });

  it("skips disabled entries with ArrowDown and Enter", async () => {
    const { container, queryByTestId } = await openPicker(
      {
        libraryFonts: [
          { family: "Disabled Font", weights: [400], enabled: false },
          { family: "Enabled Font", weights: [400], enabled: true },
        ],
      },
      sceneElements("Scene Font"),
    );

    const popover = container.querySelector(".properties-content")!;
    // start on the scene font; the next selectable entry is "Enabled Font"
    fireEvent.mouseMove(queryByTestId("font-picker-item-google:Scene Font")!);
    fireEvent.keyDown(popover, { key: KEYS.ARROW_DOWN });
    fireEvent.keyDown(popover, { key: KEYS.ENTER });

    await waitFor(() =>
      expect(window.h.state.currentItemFontFamily).toBe(
        toGoogleFontFamily("Enabled Font"),
      ),
    );
    expect(window.h.state.currentItemFontFamily).not.toBe(
      toGoogleFontFamily("Disabled Font"),
    );
  });
});

describe("FontPicker (upstream)", () => {
  describe("top picks drag & drop", () => {
    const SLOT_SIZE = 32;
    const SLOT_SPAN = 40;

    // jsdom has no layout — lay the strip slots out horizontally, and
    // everything else (the list rows) well below the strip
    beforeEach(() => {
      vi.spyOn(
        HTMLElement.prototype,
        "getBoundingClientRect",
      ).mockImplementation(function (this: HTMLElement) {
        const index = this.dataset.topPickIndex;
        if (index != null) {
          return new DOMRect(
            Number(index) * SLOT_SPAN,
            0,
            SLOT_SIZE,
            SLOT_SIZE,
          );
        }
        if (this.classList.contains("top-picks-dnd")) {
          return new DOMRect(0, 0, SLOT_SPAN * 2 + SLOT_SIZE, SLOT_SIZE);
        }
        return new DOMRect(0, 300, SLOT_SIZE, SLOT_SIZE);
      });
    });

    afterEach(() => {
      vi.restoreAllMocks();
    });

    const slotCenter = (index: number) => ({
      clientX: index * SLOT_SPAN + SLOT_SIZE / 2,
      clientY: SLOT_SIZE / 2,
    });

    const drag = async (
      source: HTMLElement,
      from: { clientX: number; clientY: number },
      to: { clientX: number; clientY: number },
    ) => {
      fireEvent.pointerDown(source, { pointerId: 1, button: 0, ...from });
      // wait out the sloppy-click grace period
      await new Promise((resolve) => setTimeout(resolve, 120));
      fireEvent.pointerMove(window, { pointerId: 1, ...to });
      fireEvent.pointerUp(window, { pointerId: 1, ...to });
      // let the post-drop click suppression lapse
      await new Promise((resolve) => setTimeout(resolve, 120));
    };

    const getStripFamilies = (container: HTMLElement) =>
      Array.from(
        container.querySelectorAll<HTMLElement>(
          ".FontPicker__top-picks [data-top-pick-index]",
        ),
      ).map((button) => button.title);

    const openFontPicker = async () => {
      const utils = await render(<Excalidraw handleKeyboardGlobally={true} />);
      Keyboard.keyPress(KEYS.T);
      act(() => {
        utils.queryByTestId("font-family-show-fonts")!.click();
      });
      await waitFor(() =>
        expect(
          document.querySelector('.dropdown-menu.fonts [title="Lilita One"]'),
        ).not.toBeNull(),
      );
      return utils;
    };

    it("pins a font dragged from the list, replacing the hovered slot", async () => {
      const { container } = await openFontPicker();

      const row = document.querySelector<HTMLElement>(
        '.dropdown-menu.fonts [title="Lilita One"]',
      )!;
      await drag(row, { clientX: 16, clientY: 316 }, slotCenter(1));

      await waitFor(() =>
        expect(h.state.fontTopPicks).toEqual([
          FONT_FAMILY.Excalifont,
          FONT_FAMILY["Lilita One"],
          FONT_FAMILY["Comic Shanns"],
        ]),
      );
      expect(getStripFamilies(container)).toEqual([
        "Hand-drawn",
        "Lilita One",
        "Code",
      ]);
      // pinning doesn't pick the font
      expect(h.state.currentItemFontFamily).not.toBe(FONT_FAMILY["Lilita One"]);
    });

    describe("cancelled with Escape", () => {
      const pointer = { pointerId: 1, button: 0, clientX: 16, clientY: 316 };
      let row: HTMLElement;

      beforeEach(async () => {
        await openFontPicker();
        row = document.querySelector<HTMLElement>(
          '.dropdown-menu.fonts [title="Lilita One"]',
        )!;
        fireEvent.pointerDown(row, pointer);
        await new Promise((resolve) => setTimeout(resolve, 120));
        fireEvent.pointerMove(window, { ...pointer, clientX: 40 });
        expect(document.body.classList).toContain(
          "excalidraw-top-picks-dnd-active",
        );
        fireEvent.keyDown(window, { key: KEYS.ESCAPE });
      });

      const expectPick = (isPicked: boolean) =>
        expect(
          h.state.currentItemFontFamily === FONT_FAMILY["Lilita One"],
        ).toBe(isPicked);

      const click = () => {
        fireEvent.pointerDown(row, pointer);
        fireEvent.pointerUp(row, pointer);
        fireEvent.click(row);
      };

      it("does not pick the font on the release, but on the next click", async () => {
        fireEvent.pointerUp(row, pointer);
        fireEvent.click(row);
        expectPick(false);
        expect(h.state.openPopup).toBe("fontFamily");

        await new Promise((resolve) => setTimeout(resolve, 120));
        click();
        expectPick(true);
      });

      it("ignores the release of another pointer", async () => {
        fireEvent.pointerUp(window, { ...pointer, pointerId: 2 });
        await new Promise((resolve) => setTimeout(resolve, 120));
        fireEvent.pointerUp(row, pointer);
        fireEvent.click(row);
        expectPick(false);
      });

      it.each(["pointercancel", "a release outside of the window"])(
        "keeps the next click after %s",
        (end) => {
          if (end === "pointercancel") {
            fireEvent.pointerCancel(window, pointer);
          }
          click();
          expectPick(true);
        },
      );
    });

    it("refuses pinning an already pinned font", async () => {
      await openFontPicker();

      const row = document.querySelector<HTMLElement>(
        '.dropdown-menu.fonts [title="Nunito"]',
      )!;
      await drag(row, { clientX: 16, clientY: 316 }, slotCenter(0));

      expect(h.state.fontTopPicks).toBe(null);
    });

    it("reorders picks dragged within the strip", async () => {
      const { container } = await openFontPicker();

      const firstPick = container.querySelector<HTMLElement>(
        '.FontPicker__top-picks [data-top-pick-index="0"]',
      )!;
      await drag(firstPick, slotCenter(0), slotCenter(2));

      await waitFor(() =>
        expect(h.state.fontTopPicks).toEqual([
          FONT_FAMILY.Nunito,
          FONT_FAMILY["Comic Shanns"],
          FONT_FAMILY.Excalifont,
        ]),
      );
      expect(getStripFamilies(container)).toEqual([
        "Normal",
        "Code",
        "Hand-drawn",
      ]);
    });

    it("pads a short customized list with unpicked defaults", async () => {
      const { container } = await openFontPicker();

      act(() => {
        API.setAppState({ fontTopPicks: [FONT_FAMILY["Lilita One"]] });
      });
      await waitFor(() =>
        expect(getStripFamilies(container)).toEqual([
          "Lilita One",
          "Hand-drawn",
          "Normal",
        ]),
      );

      // padded defaults count as pinned
      const row = document.querySelector<HTMLElement>(
        '.dropdown-menu.fonts [title="Nunito"]',
      )!;
      await drag(row, { clientX: 16, clientY: 316 }, slotCenter(0));
      expect(h.state.fontTopPicks).toEqual([FONT_FAMILY["Lilita One"]]);

      // dropping on a padded slot persists the full strip
      const code = document.querySelector<HTMLElement>(
        '.dropdown-menu.fonts [title="Comic Shanns"]',
      )!;
      await drag(code, { clientX: 16, clientY: 316 }, slotCenter(1));
      await waitFor(() =>
        expect(h.state.fontTopPicks).toEqual([
          FONT_FAMILY["Lilita One"],
          FONT_FAMILY["Comic Shanns"],
          FONT_FAMILY.Nunito,
        ]),
      );
    });

    it("resets customized picks from the tip's reset link", async () => {
      await openFontPicker();

      const getResetLink = () =>
        document.querySelector<HTMLElement>(
          ".FontPicker__tip .top-picks-dnd__tip-reset",
        );
      // nothing to reset while the picks are the defaults
      expect(getResetLink()).toBe(null);

      act(() => {
        API.setAppState({
          fontTopPicks: [FONT_FAMILY["Lilita One"], FONT_FAMILY.Nunito],
        });
      });
      await waitFor(() => expect(getResetLink()).not.toBe(null));

      act(() => {
        getResetLink()!.click();
      });

      expect(h.state.fontTopPicks).toBe(null);
      expect(h.state.openPopup).toBe("fontFamily");
      await waitFor(() => expect(getResetLink()).toBe(null));
    });
  });
});
