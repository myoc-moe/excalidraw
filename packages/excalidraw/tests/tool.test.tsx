import React from "react";
import { vi } from "vitest";

import {
  CURSOR_TYPE,
  resolvablePromise,
  TOOL_TYPE,
  updateActiveTool,
} from "@excalidraw/common";

import { restoreElements } from "../data/restore";
import { Excalidraw } from "../index";

import { findShapeByKey } from "../components/Tools";

import { API } from "./helpers/api";
import { Pointer } from "./helpers/ui";
import { act, fireEvent, GlobalTestState, render, waitFor } from "./test-utils";

import type { AppClassProperties, ExcalidrawImperativeAPI } from "../types";

describe("setActiveTool()", () => {
  const h = window.h;

  let excalidrawAPI: ExcalidrawImperativeAPI;

  const mouse = new Pointer("mouse");

  beforeEach(async () => {
    const excalidrawAPIPromise = resolvablePromise<ExcalidrawImperativeAPI>();
    await render(
      <Excalidraw
        onExcalidrawAPI={(api) => excalidrawAPIPromise.resolve(api as any)}
      />,
    );
    excalidrawAPI = await excalidrawAPIPromise;
  });

  it("should expose setActiveTool on package API", () => {
    expect(excalidrawAPI.setActiveTool).toBeDefined();
    expect(excalidrawAPI.setActiveTool).toBe(h.app.setActiveTool);
  });

  it("should set the active tool type", async () => {
    expect(h.state.activeTool.type).toBe("selection");
    act(() => {
      excalidrawAPI.setActiveTool({ type: "rectangle" });
    });
    expect(h.state.activeTool.type).toBe("rectangle");

    mouse.down(10, 10);
    mouse.up(20, 20);

    expect(h.state.activeTool.type).toBe("selection");
  });

  it("should support tool locking", async () => {
    expect(h.state.activeTool.type).toBe("selection");
    act(() => {
      excalidrawAPI.setActiveTool({ type: "rectangle", locked: true });
    });
    expect(h.state.activeTool.type).toBe("rectangle");

    mouse.down(10, 10);
    mouse.up(20, 20);

    expect(h.state.activeTool.type).toBe("rectangle");
  });

  it("should set custom tool", async () => {
    expect(h.state.activeTool.type).toBe("selection");
    act(() => {
      excalidrawAPI.setActiveTool({ type: "custom", customType: "comment" });
    });
    expect(h.state.activeTool.type).toBe("custom");
    expect(h.state.activeTool.customType).toBe("comment");
  });

  it("MyOC regression: has no magic frame tool", () => {
    expect(Object.keys(TOOL_TYPE)).not.toContain("magicframe");
  });

  it("MyOC regression: restore turns a stored magic frame into a frame and keeps its children", () => {
    const magicFrame = {
      ...API.createElement({ type: "frame", id: "magic" }),
      type: "magicframe",
      name: "AI",
    } as any;
    const child = API.createElement({ type: "rectangle", frameId: "magic" });

    const [frame, restoredChild] = restoreElements([magicFrame, child], null);

    expect(frame).toMatchObject({
      id: "magic",
      type: "frame",
      name: "AI",
      width: magicFrame.width,
      height: magicFrame.height,
    });
    expect(restoredChild.frameId).toBe("magic");
  });

  it("MyOC regression: updateScene with a magic frame renders it as a frame", async () => {
    const magicFrame = {
      ...API.createElement({
        type: "frame",
        id: "magic",
        width: 200,
        height: 200,
      }),
      type: "magicframe",
    } as any;
    const child = API.createElement({ type: "rectangle", frameId: "magic" });

    expect(() =>
      act(() => {
        API.updateScene({ elements: [magicFrame, child] });
      }),
    ).not.toThrow();

    await waitFor(() => {
      expect(h.elements.map((element) => element.type)).toEqual([
        "frame",
        "rectangle",
      ]);
    });
    expect(h.elements[0].id).toBe("magic");
    expect(h.elements[1].frameId).toBe("magic");
  });
});
describe("findShapeByKey()", () => {
  const appWithPreferredTool = (
    preferredSelectionTool: "selection" | "lasso",
  ) =>
    ({
      props: {},
      state: {
        preferredSelectionTool: {
          type: preferredSelectionTool,
        },
      },
    } as AppClassProperties);

  /** a key event with no modifier but Shift */
  const keyEvent = (key: string, shiftKey: boolean = false) => ({
    key,
    code: "",
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    shiftKey,
  });

  it("selection shortcuts activate selection when it's preferred", () => {
    const app = appWithPreferredTool("selection");

    expect(findShapeByKey(keyEvent("v"), app)).toBe("selection");
  });

  it("selection shortcuts activate lasso when it's preferred", () => {
    const app = appWithPreferredTool("lasso");

    expect(findShapeByKey(keyEvent("v"), app)).toBe("lasso");
  });

  it("MyOC regression: does not reserve number keys for drawing tools", () => {
    const app = appWithPreferredTool("selection");

    for (const key of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "0"]) {
      expect(findShapeByKey(keyEvent(key), app)).toBeNull();
    }
  });

  it("letter shortcuts are CapsLock-insensitive", () => {
    const app = appWithPreferredTool("selection");

    expect(findShapeByKey(keyEvent("V"), app)).toBe("selection");
    expect(findShapeByKey(keyEvent("R"), app)).toBe("rectangle");
    expect(findShapeByKey(keyEvent("P"), app)).toBe("freedraw");
    expect(findShapeByKey(keyEvent("X"), app)).toBe("autoshape");
  });

  it("MyOC regression: does not expose bucket fill on B", () => {
    const app = appWithPreferredTool("selection");

    expect(findShapeByKey(keyEvent("B"), app)).toBeNull();
    expect(findShapeByKey(keyEvent("b"), app)).toBeNull();
  });

  it("MyOC regression: does not expose laser on K", () => {
    const app = appWithPreferredTool("selection");

    expect(findShapeByKey(keyEvent("K"), app)).toBeNull();
    expect(findShapeByKey(keyEvent("k"), app)).toBeNull();
  });

  it("MyOC regression: does not require shift for draw to shape", () => {
    const app = appWithPreferredTool("selection");

    expect(findShapeByKey(keyEvent("X"), app)).toBe("autoshape");
    expect(findShapeByKey(keyEvent("x"), app)).toBe("autoshape");
    expect(findShapeByKey(keyEvent("X", true), app)).toBeNull();
  });

  it("does not match plain-bound tools when shift is held", () => {
    const app = appWithPreferredTool("selection");

    expect(findShapeByKey(keyEvent("R", true), app)).toBeNull();
    expect(findShapeByKey(keyEvent("V", true), app)).toBeNull();
  });
});

describe("MyOC regression: simplified toolbar", () => {
  const queryToolbarItem = (type: string) =>
    GlobalTestState.renderResult.container.querySelector<HTMLButtonElement>(
      `[data-testid="toolbar-${type}"]`,
    );

  const queryDocumentToolbarItem = (type: string) =>
    document.querySelector<HTMLButtonElement>(
      `[data-testid="toolbar-${type}"]`,
    );

  const queryAllDocumentToolbarItems = (type: string) =>
    document.querySelectorAll<HTMLButtonElement>(
      `[data-testid="toolbar-${type}"]`,
    );

  const openExtraTools = () => {
    fireEvent.click(
      GlobalTestState.renderResult.container.querySelector(
        ".App-toolbar__extra-tools-trigger",
      )!,
    );
  };

  it("MyOC regression: keeps the main toolbar to the MyOC tool list", async () => {
    await render(<Excalidraw />);

    expect(queryToolbarItem("selection")).not.toBe(null);
    expect(queryToolbarItem("freedraw")).not.toBe(null);
    expect(queryToolbarItem("text")).not.toBe(null);
    expect(queryToolbarItem("image")).not.toBe(null);
    expect(queryToolbarItem("eyedropper")).not.toBe(null);
    expect(queryToolbarItem("eraser")).not.toBe(null);
    expect(queryToolbarItem("autoshape")).toBe(null);
    expect(queryToolbarItem("objects-snap-mode")).not.toBe(null);
    expect(
      document.querySelector("[data-testid='button-smart-zoom']"),
    ).not.toBe(null);

    expect(queryToolbarItem("rectangle")).toBe(null);
    expect(queryToolbarItem("diamond")).toBe(null);
    expect(queryToolbarItem("ellipse")).toBe(null);
    expect(queryToolbarItem("arrow")).toBe(null);
    expect(queryToolbarItem("line")).toBe(null);

    expect(
      queryToolbarItem("eyedropper")!.compareDocumentPosition(
        queryToolbarItem("image")!,
      ),
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    openExtraTools();

    expect(queryDocumentToolbarItem("autoshape")).not.toBe(null);
    expect(queryDocumentToolbarItem("rectangle")).not.toBe(null);
    expect(queryDocumentToolbarItem("diamond")).not.toBe(null);
    expect(queryDocumentToolbarItem("ellipse")).not.toBe(null);
    expect(queryDocumentToolbarItem("arrow")).not.toBe(null);
    expect(queryDocumentToolbarItem("line")).not.toBe(null);
    // MyOC: frame, embed and bucket fill are in More tools; the laser stays
    // out until floref handles it for collaboration.
    expect(queryDocumentToolbarItem("frame")).not.toBe(null);
    expect(queryDocumentToolbarItem("embeddable")).not.toBe(null);
    expect(queryDocumentToolbarItem("bucketfill")).not.toBe(null);
    expect(queryDocumentToolbarItem("laser")).toBe(null);
    expect(queryAllDocumentToolbarItems("objects-snap-mode")).toHaveLength(1);
    expect(queryDocumentToolbarItem("lock")).not.toBe(null);
  });

  it("MyOC regression: keeps draw to shape above shape tools in the menu", async () => {
    await render(<Excalidraw />);

    openExtraTools();

    const drawToShape = queryDocumentToolbarItem("autoshape")!;

    for (const type of ["rectangle", "diamond", "ellipse", "arrow", "line"]) {
      expect(
        drawToShape.compareDocumentPosition(queryDocumentToolbarItem(type)!),
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    }
  });
});

describe("MyOC regression: compact toolbar shortcuts", () => {
  afterEach(() => {
    localStorage.removeItem("excalidraw.desktopUIMode");
  });

  it("MyOC regression: shows the selection shortcut on the compact desktop toolbar", async () => {
    localStorage.setItem("excalidraw.desktopUIMode", "compact");

    await render(<Excalidraw UIOptions={{ getFormFactor: () => "desktop" }} />);
    act(() => {
      window.h.app.refreshEditorInterface();
      window.h.app.refresh();
    });

    const toolbar = document.querySelector<HTMLElement>(
      ".App-toolbar--compact",
    );
    const selectionButton = toolbar?.querySelector<HTMLButtonElement>(
      '[data-testid="toolbar-selection"]',
    );
    const keybinding = selectionButton?.querySelector<HTMLElement>(
      ".ToolIcon__keybinding",
    );

    expect(toolbar).not.toBeNull();
    expect(keybinding?.textContent).toBe("V");
    expect(getComputedStyle(keybinding!).display).not.toBe("none");
    expect(selectionButton?.getAttribute("aria-keyshortcuts")).toBe("V");
  });
});

describe("MyOC regression: compact selected image actions", () => {
  afterEach(() => {
    localStorage.removeItem("excalidraw.desktopUIMode");
  });

  it("MyOC regression: keeps keyboard hints visible on compact top actions", async () => {
    localStorage.setItem("excalidraw.desktopUIMode", "compact");

    await render(<Excalidraw UIOptions={{ getFormFactor: () => "desktop" }} />);
    act(() => {
      window.h.app.refreshEditorInterface();
      window.h.app.refresh();
    });

    const toolbar = document.querySelector<HTMLElement>(
      ".App-toolbar--compact",
    );
    const freedrawButton = toolbar?.querySelector<HTMLButtonElement>(
      '[data-testid="toolbar-freedraw"]',
    );
    const keybinding = freedrawButton?.querySelector<HTMLElement>(
      ".ToolIcon__keybinding",
    );

    expect(toolbar).not.toBeNull();
    expect(keybinding?.textContent).toBe("P");
    expect(getComputedStyle(keybinding!).display).not.toBe("none");
    expect(freedrawButton?.getAttribute("aria-keyshortcuts")).toBe("P");
  });

  it("keeps image layout actions and smart zoom in the floating actions island", async () => {
    localStorage.setItem("excalidraw.desktopUIMode", "compact");
    (global as any).ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    await render(<Excalidraw UIOptions={{ getFormFactor: () => "desktop" }} />);
    fireEvent.resize(window);

    const imageA = API.createElement({
      type: "image",
      id: "compact_image_A",
      fileId: "compact_file_A",
      x: 0,
      y: 0,
      width: 100,
      height: 100,
    });
    const imageB = API.createElement({
      type: "image",
      id: "compact_image_B",
      fileId: "compact_file_B",
      x: 110,
      y: 0,
      width: 100,
      height: 100,
    });

    API.updateScene({
      elements: [imageA, imageB],
      appState: {
        selectedElementIds: {
          [imageA.id]: true,
          [imageB.id]: true,
        },
      },
    });

    const actionsTrigger = await waitFor(() => {
      const trigger = document.querySelector<HTMLButtonElement>(
        '.compact-shape-actions-island button[title="Actions"]',
      );
      expect(trigger).not.toBe(null);
      return trigger!;
    });
    fireEvent.click(actionsTrigger);

    await waitFor(() => {
      const popover = document.querySelector(".properties-content");
      expect(
        popover?.querySelector('button[title^="Arrange elements"]'),
      ).not.toBe(null);
      expect(
        popover?.querySelector('button[title="Normalize images"]'),
      ).not.toBe(null);
      expect(
        popover?.querySelector(
          '[data-testid="button-smart-zoom"][title="Smart Zoom - F"]',
        ),
      ).not.toBe(null);
    });
  });
});

describe("props.activeTool (forced tool)", () => {
  const h = window.h;
  const mouse = new Pointer("mouse");

  const queryToolButton = (type: string) =>
    GlobalTestState.renderResult.container.querySelector<HTMLButtonElement>(
      `[data-testid="toolbar-${type}"]`,
    );

  beforeEach(() => {
    mouse.reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("forces the tool from the first render, behaving as locked", async () => {
    await render(<Excalidraw activeTool={{ type: "rectangle" }} />);
    expect(h.state.activeTool.type).toBe("rectangle");
    // forcing behaves as locked without mutating the user's padlock state
    expect(h.state.activeTool.locked).toBe(false);
    // the cursor reflects the forced tool without any pointer interaction
    expect(GlobalTestState.interactiveCanvas.style.cursor).toBe(
      CURSOR_TYPE.CROSSHAIR,
    );

    // drawing doesn't revert to selection, and the drawn element isn't
    // auto-selected (locked-tool behavior)
    mouse.down(10, 10);
    mouse.up(20, 20);
    expect(h.state.activeTool.type).toBe("rectangle");
    expect(h.elements.length).toBe(1);
    expect(h.state.selectedElementIds).toEqual({});
  });

  it("does not clobber the user's padlock preference", async () => {
    await render(<Excalidraw handleKeyboardGlobally={true} />);

    // user locks the tool (Q)
    fireEvent.keyDown(document, { key: "q", code: "KeyQ" });
    expect(h.state.activeTool.locked).toBe(true);

    // forcing & unforcing leaves the preference alone
    GlobalTestState.renderResult.rerender(
      <Excalidraw
        activeTool={{ type: "freedraw" }}
        handleKeyboardGlobally={true}
      />,
    );
    expect(h.state.activeTool.type).toBe("freedraw");
    expect(h.state.activeTool.locked).toBe(true);

    GlobalTestState.renderResult.rerender(
      <Excalidraw handleKeyboardGlobally={true} />,
    );
    expect(h.state.activeTool.locked).toBe(true);
  });

  it("ignores user & API tool switching without side effects", async () => {
    await render(
      <Excalidraw
        activeTool={{ type: "selection" }}
        handleKeyboardGlobally={true}
      />,
    );
    const rect = API.createElement({
      type: "rectangle",
      x: 10,
      y: 10,
      width: 50,
      height: 50,
    });
    API.setElements([rect]);
    API.setAppState({ selectedElementIds: { [rect.id]: true } });

    // the letter shortcut is refused before it can clear the selection
    fireEvent.keyDown(document, { key: "r", code: "KeyR" });
    expect(h.state.activeTool.type).toBe("selection");
    expect(h.state.selectedElementIds).toEqual({ [rect.id]: true });

    // the imperative API is refused as well — the prop is the single owner
    act(() => {
      h.app.setActiveTool({ type: "freedraw" });
    });
    expect(h.state.activeTool.type).toBe("selection");
  });

  it("keeps the tool in sync with prop changes, until unset", async () => {
    await render(<Excalidraw activeTool={{ type: "rectangle" }} />);
    expect(h.state.activeTool.type).toBe("rectangle");

    GlobalTestState.renderResult.rerender(
      <Excalidraw activeTool={{ type: "custom", customType: "comment" }} />,
    );
    expect(h.state.activeTool.type).toBe("custom");
    expect(h.state.activeTool.customType).toBe("comment");

    // customType-only changes are picked up
    GlobalTestState.renderResult.rerender(
      <Excalidraw activeTool={{ type: "custom", customType: "pin" }} />,
    );
    expect(h.state.activeTool.customType).toBe("pin");

    // unset → uncontrolled: the current tool stays, switching works again
    GlobalTestState.renderResult.rerender(<Excalidraw />);
    expect(h.state.activeTool.customType).toBe("pin");
    act(() => {
      h.app.setActiveTool({ type: "freedraw" });
    });
    expect(h.state.activeTool.type).toBe("freedraw");
  });

  it("snaps back when internal flows reset the tool", async () => {
    await render(<Excalidraw activeTool={{ type: "laser" }} />);
    expect(h.state.activeTool.type).toBe("laser");

    // simulate a funnel-bypassing writer (restore on scene load,
    // actionFinalize, ...)
    act(() => {
      API.setAppState({
        activeTool: updateActiveTool(h.state, { type: "selection" }),
      });
    });
    expect(h.state.activeTool.type).toBe("laser");
  });

  it("renders non-forced toolbar buttons disabled and gates the tool lock", async () => {
    await render(
      <Excalidraw
        activeTool={{ type: "freedraw" }}
        handleKeyboardGlobally={true}
      />,
    );

    expect(queryToolButton("freedraw")!.disabled).toBe(false);
    expect(queryToolButton("freedraw")!.getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(queryToolButton("text")!.disabled).toBe(true);
    expect(queryToolButton("eraser")!.disabled).toBe(true);

    // the extra-tools dropdown items are disabled as well, and the lock item
    // is not offered
    fireEvent.click(
      GlobalTestState.renderResult.container.querySelector(
        ".App-toolbar__extra-tools-trigger",
      )!,
    );
    for (const type of ["frame", "rectangle", "bucketfill"]) {
      const item = document.querySelector<HTMLButtonElement>(
        `[data-testid="toolbar-${type}"]`,
      );
      expect(item).not.toBe(null);
      expect(item!.disabled).toBe(true);
    }
    expect(document.querySelector('[data-testid="toolbar-lock"]')).toBe(null);

    // Q (toggle tool lock) is ignored — locking is implied while forced
    expect(h.state.activeTool.locked).toBe(false);
    fireEvent.keyDown(document, { key: "q", code: "KeyQ" });
    expect(h.state.activeTool.locked).toBe(false);
    expect(h.state.activeTool.type).toBe("freedraw");
  });

  it("cannot force the image tool", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await render(<Excalidraw activeTool={{ type: "image" } as any} />);
    expect(h.state.activeTool.type).toBe("selection");
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining(`"image" tool cannot be forced`),
    );
  });

  it("composes with interaction.enabled.tools (presenter → viewer)", async () => {
    await render(
      <Excalidraw
        activeTool={{ type: "laser" }}
        interaction={{ enabled: { tools: { laser: true } } }}
      />,
    );
    // presenter: forced laser while otherwise non-interactive
    expect(h.state.activeTool.type).toBe("laser");
    expect(h.app.isInteractionEnabled()).toBe(false);
    expect(h.app.isToolSupported("laser")).toBe(true);
    // the laser cursor applies without any pointer interaction
    expect(GlobalTestState.interactiveCanvas.style.cursor).toContain("url(");

    // viewer: fully inert, tool resolves to the default selection
    GlobalTestState.renderResult.rerender(
      <Excalidraw activeTool={{ type: "selection" }} interaction={false} />,
    );
    expect(h.state.activeTool.type).toBe("selection");

    // back to presenter
    GlobalTestState.renderResult.rerender(
      <Excalidraw
        activeTool={{ type: "laser" }}
        interaction={{ enabled: { tools: { laser: true } } }}
      />,
    );
    expect(h.state.activeTool.type).toBe("laser");
  });

  it("forcing a non-activatable tool resolves to selection until activatable", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    await render(
      <Excalidraw activeTool={{ type: "laser" }} interaction={false} />,
    );
    expect(h.state.activeTool.type).toBe("selection");
    expect(warnSpy).toHaveBeenCalled();

    // the tool becomes activatable → the forced tool applies
    GlobalTestState.renderResult.rerender(
      <Excalidraw
        activeTool={{ type: "laser" }}
        interaction={{ enabled: { tools: { laser: true } } }}
      />,
    );
    expect(h.state.activeTool.type).toBe("laser");
  });
});

describe("toolbar", () => {
  const queryTool = (type: string) =>
    document.querySelector<HTMLButtonElement>(
      `[data-testid="toolbar-${type}"]`,
    );
  const openExtraTools = () =>
    fireEvent.click(
      document.querySelector(".App-toolbar__extra-tools-trigger")!,
    );

  it("MyOC regression: keeps the image tool on the main toolbar and the sticky note in the more-tools menu", async () => {
    await render(<Excalidraw />);
    expect(queryTool("image")).not.toBe(null);
    expect(queryTool("stickynote")).toBe(null);

    openExtraTools();
    expect(queryTool("stickynote")).not.toBe(null);
    expect(queryTool("rectangle")).not.toBe(null);
  });

  it("hides the image tool through UIOptions.tools.image", async () => {
    await render(<Excalidraw UIOptions={{ tools: { image: false } }} />);
    expect(queryTool("image")).toBe(null);
    openExtraTools();
    expect(queryTool("image")).toBe(null);
  });

  const MORE_TOOLS_TAIL = [
    "line",
    "stickynote",
    "frame",
    "embeddable",
    "bucketfill",
  ];

  const getMenuToolTypes = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        ".App-toolbar__extra-tools-dropdown [data-testid^='toolbar-']",
      ),
    ).map((item) => item.dataset.testid!.replace("toolbar-", ""));

  it("MyOC regression: lists line, sticky note, frame, embed and bucket fill in that order in More tools", async () => {
    await render(<Excalidraw />);
    openExtraTools();

    const types = getMenuToolTypes();
    const start = types.indexOf("line");
    expect(types.slice(start, start + MORE_TOOLS_TAIL.length)).toEqual(
      MORE_TOOLS_TAIL,
    );
  });

  it("MyOC regression: the mobile More tools menu lists sticky note, frame, embed and bucket fill, and no laser", async () => {
    await render(<Excalidraw UIOptions={{ getFormFactor: () => "phone" }} />);
    fireEvent.resize(window);
    await waitFor(() =>
      expect(window.h.app.editorInterface.formFactor).toBe("phone"),
    );

    fireEvent.click(
      document.querySelector(".App-toolbar__extra-tools-trigger--mobile")!,
    );

    const types = getMenuToolTypes();
    const start = types.indexOf("line");
    expect(start).toBeGreaterThan(-1);
    expect(types.slice(start, start + MORE_TOOLS_TAIL.length)).toEqual(
      MORE_TOOLS_TAIL,
    );
    expect(types).not.toContain("laser");
  });

  it("MyOC regression: shows the laser on the more-tools trigger, also in collaboration", async () => {
    await render(<Excalidraw isCollaborating />);
    act(() => {
      window.h.app.setActiveTool({ type: "laser" });
    });
    expect(
      document.querySelector(".App-toolbar__extra-tools-trigger"),
    ).toHaveClass("App-toolbar__extra-tools-trigger--selected");

    openExtraTools();
    expect(queryTool("laser")).toBe(null);
  });
});
