import React from "react";

import { Excalidraw, MainMenu } from "../../index";
import { render, queryAllByTestId } from "../../tests/test-utils";

describe("Test internal component fallback rendering", () => {
  it("MyOC regression: renders only the host menu (custom menu first scenario)", async () => {
    const { container } = await render(
      <div>
        <Excalidraw compressImageFile={async (file) => file}>
          <MainMenu>test</MainMenu>
        </Excalidraw>
        <Excalidraw compressImageFile={async (file) => file} />
      </div>,
    );

    expect(queryAllByTestId(container, "main-menu-trigger")?.length).toBe(1);

    const excalContainers = container.querySelectorAll<HTMLDivElement>(
      ".excalidraw-container",
    );

    expect(
      queryAllByTestId(excalContainers[0], "main-menu-trigger")?.length,
    ).toBe(1);
    expect(
      queryAllByTestId(excalContainers[1], "main-menu-trigger")?.length,
    ).toBe(0);
  });

  it("MyOC regression: renders only the host menu (no menu first scenario)", async () => {
    const { container } = await render(
      <div>
        <Excalidraw compressImageFile={async (file) => file} />
        <Excalidraw compressImageFile={async (file) => file}>
          <MainMenu>test</MainMenu>
        </Excalidraw>
      </div>,
    );

    expect(queryAllByTestId(container, "main-menu-trigger")?.length).toBe(1);

    const excalContainers = container.querySelectorAll<HTMLDivElement>(
      ".excalidraw-container",
    );

    expect(
      queryAllByTestId(excalContainers[0], "main-menu-trigger")?.length,
    ).toBe(0);
    expect(
      queryAllByTestId(excalContainers[1], "main-menu-trigger")?.length,
    ).toBe(1);
  });

  it("should render only one menu per excalidraw instance (two custom menus scenario)", async () => {
    const { container } = await render(
      <div>
        <Excalidraw compressImageFile={async (file) => file}>
          <MainMenu>test</MainMenu>
        </Excalidraw>
        <Excalidraw compressImageFile={async (file) => file}>
          <MainMenu>test</MainMenu>
        </Excalidraw>
      </div>,
    );

    expect(queryAllByTestId(container, "main-menu-trigger")?.length).toBe(2);

    const excalContainers = container.querySelectorAll<HTMLDivElement>(
      ".excalidraw-container",
    );

    expect(
      queryAllByTestId(excalContainers[0], "main-menu-trigger")?.length,
    ).toBe(1);
    expect(
      queryAllByTestId(excalContainers[1], "main-menu-trigger")?.length,
    ).toBe(1);
  });

  it("MyOC regression: renders no menu without a host menu (two editors)", async () => {
    const { container } = await render(
      <div>
        <Excalidraw compressImageFile={async (file) => file} />
        <Excalidraw compressImageFile={async (file) => file} />
      </div>,
    );

    expect(queryAllByTestId(container, "main-menu-trigger")?.length).toBe(0);

    const excalContainers = container.querySelectorAll<HTMLDivElement>(
      ".excalidraw-container",
    );

    expect(
      queryAllByTestId(excalContainers[0], "main-menu-trigger")?.length,
    ).toBe(0);
    expect(
      queryAllByTestId(excalContainers[1], "main-menu-trigger")?.length,
    ).toBe(0);
  });
});
