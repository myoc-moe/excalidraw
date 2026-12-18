import React from "react";

import type { ExcalidrawTextElement } from "@excalidraw/element/types";

import {
  cleanAppStateForExport,
  clearAppStateForDatabase,
  clearAppStateForLocalStorage,
  getDefaultAppState,
} from "../appState";
import { Excalidraw } from "../index";

import { Pointer, UI } from "./helpers/ui";
import { fireEvent, queryByTestId, render } from "./test-utils";

const { h } = window;

describe("appState", () => {
  it("MyOC regression: never persists viewpoint flips", () => {
    const appState = {
      ...getDefaultAppState(),
      viewpointFlip: { horizontal: true, vertical: true },
    };

    expect(clearAppStateForLocalStorage(appState)).not.toHaveProperty(
      "viewpointFlip",
    );
    expect(cleanAppStateForExport(appState)).not.toHaveProperty(
      "viewpointFlip",
    );
    expect(clearAppStateForDatabase(appState)).not.toHaveProperty(
      "viewpointFlip",
    );
  });

  it("changing fontSize with text tool selected (no element created yet)", async () => {
    const { container } = await render(
      <Excalidraw
        compressImageFile={async (file) => file}
        initialData={{
          appState: {
            currentItemFontSize: 30,
          },
        }}
      />,
    );

    UI.clickTool("text");

    expect(h.state.currentItemFontSize).toBe(30);
    fireEvent.click(queryByTestId(container, "fontSize-small")!);
    expect(h.state.currentItemFontSize).toBe(16);

    const mouse = new Pointer("mouse");

    mouse.clickAt(100, 100);

    expect((h.elements[0] as ExcalidrawTextElement).fontSize).toBe(16);
  });
});
