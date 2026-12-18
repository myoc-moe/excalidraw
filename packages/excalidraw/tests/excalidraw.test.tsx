import { queryByText, queryByTestId } from "@testing-library/react";

import { THEME } from "@excalidraw/common";

import * as ExcalidrawPackage from "../index";
import { Excalidraw, Footer, MainMenu } from "../index";

import {
  act,
  fireEvent,
  GlobalTestState,
  toggleMenu,
  render,
  waitFor,
} from "./test-utils";

const { h } = window;

describe("<Excalidraw compressImageFile={async (file) => file}/>", () => {
  afterEach(() => {
    const menu = document.querySelector(".dropdown-menu");
    if (menu) {
      toggleMenu(document.querySelector(".excalidraw")!);
    }
  });

  describe("Test zenModeEnabled prop", () => {
    it('should not show zen mode option in context menu when zenModeEnabled is "undefined"', async () => {
      const { container } = await render(
        <Excalidraw compressImageFile={async (file) => file} />,
      );
      expect(
        container.getElementsByClassName("disable-zen-mode--visible").length,
      ).toBe(0);
      expect(h.state.zenModeEnabled).toBe(false);

      fireEvent.contextMenu(GlobalTestState.interactiveCanvas, {
        button: 2,
        clientX: 1,
        clientY: 1,
      });
      const contextMenu = document.querySelector(".context-menu");
      expect(queryByText(contextMenu as HTMLElement, "Zen mode")).toBe(null);
      expect(h.state.zenModeEnabled).toBe(false);
      expect(
        container.getElementsByClassName("disable-zen-mode--visible").length,
      ).toBe(0);
    });

    it("should not restore zen mode from initialData", async () => {
      const { container } = await render(
        <Excalidraw
          compressImageFile={async (file) => file}
          initialData={{ appState: { zenModeEnabled: true } }}
        />,
      );
      expect(
        container.getElementsByClassName("disable-zen-mode--visible").length,
      ).toBe(0);
      expect(h.state.zenModeEnabled).toBe(false);

      fireEvent.contextMenu(GlobalTestState.interactiveCanvas, {
        button: 2,
        clientX: 1,
        clientY: 1,
      });
      const contextMenu = document.querySelector(".context-menu");
      expect(queryByText(contextMenu as HTMLElement, "Zen mode")).toBe(null);
      expect(h.state.zenModeEnabled).toBe(false);
      expect(
        container.getElementsByClassName("disable-zen-mode--visible").length,
      ).toBe(0);
    });
  });

  it("should render the footer only when Footer is passed as children", async () => {
    //Footer not passed hence it will not render the footer
    let { container } = await render(
      <Excalidraw compressImageFile={async (file) => file}>
        <div>This is a custom footer</div>
      </Excalidraw>,
    );
    expect(container.querySelector(".footer-center")).toBe(null);

    // Footer passed hence it will render the footer
    ({ container } = await render(
      <Excalidraw compressImageFile={async (file) => file}>
        <Footer>
          <div>This is a custom footer</div>
        </Footer>
      </Excalidraw>,
    ));
    expect(container.querySelector(".footer-center")).toMatchInlineSnapshot(
      `
      <div
        class="footer-center zen-mode-transition"
      >
        <div>
          This is a custom footer
        </div>
      </div>
    `,
    );
  });

  describe("Test gridModeEnabled prop", () => {
    it('should show grid mode in context menu when gridModeEnabled is "undefined"', async () => {
      const { container } = await render(
        <Excalidraw compressImageFile={async (file) => file} />,
      );
      expect(h.state.gridModeEnabled).toBe(false);

      expect(
        container.getElementsByClassName("disable-zen-mode--visible").length,
      ).toBe(0);
      fireEvent.contextMenu(GlobalTestState.interactiveCanvas, {
        button: 2,
        clientX: 1,
        clientY: 1,
      });
      const contextMenu = document.querySelector(".context-menu");
      fireEvent.click(queryByText(contextMenu as HTMLElement, "Toggle grid")!);
      expect(h.state.gridModeEnabled).toBe(true);
    });

    it('should not show grid mode in context menu when gridModeEnabled is not "undefined"', async () => {
      const { container } = await render(
        <Excalidraw
          compressImageFile={async (file) => file}
          gridModeEnabled={false}
        />,
      );
      expect(h.state.gridModeEnabled).toBe(false);

      expect(
        container.getElementsByClassName("disable-zen-mode--visible").length,
      ).toBe(0);
      fireEvent.contextMenu(GlobalTestState.interactiveCanvas, {
        button: 2,
        clientX: 1,
        clientY: 1,
      });
      const contextMenu = document.querySelector(".context-menu");
      expect(queryByText(contextMenu as HTMLElement, "Show grid")).toBe(null);
      expect(h.state.gridModeEnabled).toBe(false);
    });
  });

  it("MyOC regression: does not export removed components", () => {
    for (const name of [
      "DefaultSidebar",
      "LiveCollaborationTrigger",
      "Stats",
      "OverwriteConfirmDialog",
    ]) {
      expect(ExcalidrawPackage).not.toHaveProperty(name);
    }
    // kept: the host can place its own footer content
    expect(ExcalidrawPackage).toHaveProperty("Footer");
  });

  describe("MyOC regression: no default main menu", () => {
    it("renders no main menu without a host MainMenu", async () => {
      const { container } = await render(
        <Excalidraw compressImageFile={async (file) => file} />,
      );
      expect(queryByTestId(container, "main-menu-trigger")).toBeNull();
    });

    it("has no file, export, socials, theme or background items", async () => {
      const { container } = await render(
        <Excalidraw compressImageFile={async (file) => file}>
          <MainMenu>
            <MainMenu.DefaultItems.Help />
          </MainMenu>
        </Excalidraw>,
      );
      //open menu
      toggleMenu(container);
      const dropdownMenu = queryByTestId(container, "dropdown-menu");
      expect(dropdownMenu).toBeTruthy();
      for (const testId of [
        "load-button",
        "save-button",
        "save-as-button",
        "json-export-button",
        "image-export-button",
        "toggle-dark-mode",
        "canvas-background-picker",
        "collab-button",
      ]) {
        expect(queryByTestId(container, testId)).toBeNull();
      }
      expect(queryByText(dropdownMenu as HTMLElement, "GitHub")).toBeNull();
      expect(Object.keys(MainMenu.DefaultItems).sort()).toEqual([
        "Help",
        "Preferences",
        "PreferencesToggleGridModeItem",
        "SearchMenu",
      ]);
    });
  });

  describe("Test theme prop", () => {
    it("should sync export theme with the UI theme", async () => {
      await render(
        <Excalidraw
          compressImageFile={async (file) => file}
          theme={THEME.DARK}
        />,
      );

      expect(h.state.exportWithDarkMode).toBe(true);

      act(() => {
        h.setState({ exportWithDarkMode: false });
      });

      await waitFor(() => {
        expect(h.state.exportWithDarkMode).toBe(true);
      });
    });
  });

  describe("Test name prop", () => {
    it("should set the name when the name prop is present", async () => {
      await render(
        <Excalidraw compressImageFile={async (file) => file} name="test" />,
      );
      expect(h.app.getName()).toBe("test");
    });
  });

  describe("Test autoFocus prop", () => {
    it("should not focus when autoFocus is false", async () => {
      const { container } = await render(
        <Excalidraw compressImageFile={async (file) => file} />,
      );

      expect(
        container.querySelector(".excalidraw") === document.activeElement,
      ).toBe(false);
    });

    it("should focus when autoFocus is true", async () => {
      const { container } = await render(
        <Excalidraw
          compressImageFile={async (file) => file}
          autoFocus={true}
        />,
      );

      expect(
        container.querySelector(".excalidraw") === document.activeElement,
      ).toBe(true);
    });
  });

  describe("<MainMenu/>", () => {
    it("should render main menu with host menu items if passed from host", async () => {
      const { container } = await render(
        <Excalidraw compressImageFile={async (file) => file}>
          <MainMenu>
            <MainMenu.Item onSelect={() => window.alert("Clicked")}>
              Click me
            </MainMenu.Item>
            <MainMenu.ItemLink href="blog.excalidaw.com">
              Excalidraw blog
            </MainMenu.ItemLink>
            <MainMenu.ItemCustom>
              <button
                style={{ height: "2rem" }}
                onClick={() => window.alert("custom menu item")}
              >
                custom menu item
              </button>
            </MainMenu.ItemCustom>
            <MainMenu.DefaultItems.Help />
          </MainMenu>
        </Excalidraw>,
      );
      //open menu
      toggleMenu(container);
      const dropdownMenu = queryByTestId(container, "dropdown-menu");
      expect(dropdownMenu).toBeTruthy();
      expect(queryByText(dropdownMenu as HTMLElement, "Click me")).toBeTruthy();
      expect(
        queryByText(dropdownMenu as HTMLElement, "custom menu item"),
      ).toBeTruthy();
      expect(queryByTestId(container, "help-menu-item")).toBeTruthy();

      const blogLink = queryByText(
        dropdownMenu as HTMLElement,
        "Excalidraw blog",
      )?.closest("a");
      expect(blogLink?.getAttribute("href")).toBe("blog.excalidaw.com");
    });
  });
});
