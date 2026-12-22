import { useState } from "react";
import clsx from "clsx";

import { actionToggleObjectsSnapMode } from "../actions";
import { getShortcutFromShortcutName } from "../actions/shortcuts";
import { t } from "../i18n";

import DropdownMenu from "./dropdownMenu/DropdownMenu";
import { useKeymap } from "./App";
import { IconButton } from "./IconButton";
import {
  EraserToolButton,
  FreedrawToolButton,
  getToolShortcut,
  HandToolButton,
  ImageToolButton,
  isToolButtonDisabled,
  MYOC_EXTRA_TOOL_TYPES,
  RotateViewToolButton,
  SelectionToolPopover,
  TextToolButton,
  TOOLS,
} from "./Tools";

import {
  TextIcon,
  ImageIcon,
  DotsIcon,
  LockedIcon,
  magnetIcon,
  UnlockedIcon,
  eyeDropperIcon,
} from "./icons";

import "./ToolIcon.scss";
import "./MobileToolbar.scss";

import type { ActionManager } from "../actions/manager";
import type { AppClassProperties, UIAppState } from "../types";
import type { ToolbarToolType } from "./Tools";

type MobileToolbarProps = {
  app: AppClassProperties;
  actionManager: ActionManager;
  setAppState: React.Component<any, UIAppState>["setState"];
};

const ObjectsSnapModeButton = ({
  actionManager,
  app,
}: {
  actionManager: ActionManager;
  app: AppClassProperties;
}) => {
  if (!actionManager.isActionEnabled(actionToggleObjectsSnapMode)) {
    return null;
  }

  const label = t("buttons.objectsSnapMode");
  return (
    <IconButton
      type="toggle"
      icon={magnetIcon}
      checked={app.state.objectsSnapModeEnabled}
      title={label}
      aria-label={label}
      data-testid="toolbar-objects-snap-mode"
      onSelect={() =>
        actionManager.executeAction(actionToggleObjectsSnapMode, "ui")
      }
    />
  );
};

const StrokeEyeDropperButton = ({ app }: { app: AppClassProperties }) => (
  <IconButton
    type="button"
    icon={eyeDropperIcon}
    title={t("labels.eyeDropper")}
    aria-label={t("labels.eyeDropper")}
    data-testid="toolbar-eyedropper"
    onClick={() =>
      app.openEyeDropper({ type: "stroke", swapPreviewOnAlt: false })
    }
  />
);

export const MobileToolbar = ({
  app,
  actionManager,
  setAppState,
}: MobileToolbarProps) => {
  const keymap = useKeymap();
  const activeTool = app.state.activeTool;
  const imageToolEnabled = app.props.UIOptions.tools?.image !== false;
  const [isOtherShapesMenuOpen, setIsOtherShapesMenuOpen] = useState(false);

  const [toolbarWidth, setToolbarWidth] = useState(0);

  const WIDTH = 32;
  const GAP = 6;

  // hand, selection, freedraw, eraser, others, magnet, and rotate view
  const MIN_TOOLS = app.props.viewRotationEnabled ? 7 : 6;
  // the divider before the magnet, with its gap
  const DIVIDER = 1 + GAP;
  const MIN_WIDTH = MIN_TOOLS * WIDTH + (MIN_TOOLS - 1) * GAP + DIVIDER;
  const ADDITIONAL_WIDTH = WIDTH + GAP;

  const showTextToolOutside = toolbarWidth >= MIN_WIDTH + 1 * ADDITIONAL_WIDTH;
  // Moving Image outside also promotes the eyedropper.
  const showImageToolOutside =
    imageToolEnabled && toolbarWidth >= MIN_WIDTH + 3 * ADDITIONAL_WIDTH;

  const extraTools: readonly typeof activeTool.type[] = (
    ["text", "image"] as const
  ).filter((tool) => {
    if (showTextToolOutside && tool === "text") {
      return false;
    }
    if ((!imageToolEnabled || showImageToolOutside) && tool === "image") {
      return false;
    }
    return true;
  });
  const menuToolSelected = MYOC_EXTRA_TOOL_TYPES.includes(
    activeTool.type as typeof MYOC_EXTRA_TOOL_TYPES[number],
  );
  const extraToolSelected =
    menuToolSelected || extraTools.includes(activeTool.type);
  const extraIcon = extraToolSelected
    ? menuToolSelected
      ? TOOLS[activeTool.type as ToolbarToolType].icon
      : activeTool.type === "text"
      ? TextIcon
      : activeTool.type === "image"
      ? ImageIcon
      : DotsIcon
    : DotsIcon;

  const toolProps = { app, activeTool, hideShortcut: true };

  return (
    <div
      className="mobile-toolbar"
      ref={(div) => {
        if (div) {
          const toolbarItem = div.closest<HTMLElement>(
            '[data-ui-layout-item="toolbar"]',
          );
          const toolbarIsland = div.closest<HTMLElement>(".App-toolbar");
          const availableWidth =
            toolbarItem?.getBoundingClientRect().width ??
            div.getBoundingClientRect().width;
          const maxWidth = toolbarIsland
            ? Number.parseFloat(getComputedStyle(toolbarIsland).maxWidth)
            : Number.POSITIVE_INFINITY;
          const horizontalPadding = toolbarIsland
            ? Number.parseFloat(getComputedStyle(toolbarIsland).paddingLeft) +
              Number.parseFloat(getComputedStyle(toolbarIsland).paddingRight)
            : 0;

          setToolbarWidth(
            Math.max(
              0,
              Math.min(
                availableWidth,
                Number.isFinite(maxWidth) ? maxWidth : availableWidth,
              ) - horizontalPadding,
            ),
          );
        }
      }}
    >
      {/* Hand Tool */}
      <HandToolButton {...toolProps} />

      {/* MyOC: Rotate View Tool */}
      <RotateViewToolButton {...toolProps} />

      {/* Selection Tool */}
      <SelectionToolPopover {...toolProps} setAppState={setAppState} />

      {/* Free Draw */}
      <FreedrawToolButton {...toolProps} />

      {/* Eraser */}
      <EraserToolButton {...toolProps} />

      {/* Text Tool */}
      {showTextToolOutside && <TextToolButton {...toolProps} />}

      {showImageToolOutside && <StrokeEyeDropperButton app={app} />}

      {/* Image */}
      {showImageToolOutside && <ImageToolButton {...toolProps} />}

      {/* Other Shapes */}
      <DropdownMenu open={isOtherShapesMenuOpen}>
        <DropdownMenu.Trigger
          className={clsx(
            "App-toolbar__extra-tools-trigger App-toolbar__extra-tools-trigger--mobile",
            {
              "App-toolbar__extra-tools-trigger--selected":
                extraToolSelected || isOtherShapesMenuOpen,
            },
          )}
          onToggle={() => {
            setIsOtherShapesMenuOpen(!isOtherShapesMenuOpen);
            setAppState({ openMenu: null, openPopup: null });
          }}
          title={t("toolBar.extraTools")}
          style={{
            width: WIDTH,
            height: WIDTH,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {extraIcon}
        </DropdownMenu.Trigger>
        <DropdownMenu.Content
          onClickOutside={() => setIsOtherShapesMenuOpen(false)}
          onSelect={() => setIsOtherShapesMenuOpen(false)}
          className="App-toolbar__extra-tools-dropdown"
          align="start"
        >
          {MYOC_EXTRA_TOOL_TYPES.map((type) => (
            <DropdownMenu.Item
              key={type}
              onSelect={() => app.setActiveTool({ type })}
              icon={TOOLS[type].icon as React.ReactElement}
              data-testid={`toolbar-${type}`}
              selected={activeTool.type === type}
              shortcut={getToolShortcut(type, keymap)}
              disabled={isToolButtonDisabled(app, type)}
            >
              {t(`toolBar.${type}`)}
            </DropdownMenu.Item>
          ))}
          {app.props.activeTool == null && (
            <>
              <div className="App-toolbar__dropdown-divider" />
              <DropdownMenu.Item
                onSelect={() => app.toggleLock()}
                icon={app.state.activeTool.locked ? LockedIcon : UnlockedIcon}
                data-testid="toolbar-lock"
                selected={app.state.activeTool.locked}
                shortcut={getShortcutFromShortcutName(
                  "toolLock",
                  undefined,
                  keymap,
                )}
              >
                {t("toolBar.lock-short")}
              </DropdownMenu.Item>
            </>
          )}
          {!showTextToolOutside && (
            <DropdownMenu.Item
              onSelect={() => app.setActiveTool({ type: "text" })}
              icon={TextIcon}
              shortcut={getToolShortcut("text", keymap)}
              data-testid="toolbar-text"
              selected={activeTool.type === "text"}
              disabled={isToolButtonDisabled(app, "text")}
            >
              {t("toolBar.text")}
            </DropdownMenu.Item>
          )}

          {imageToolEnabled && !showImageToolOutside && (
            <DropdownMenu.Item
              onSelect={() => app.setActiveTool({ type: "image" })}
              icon={ImageIcon}
              data-testid="toolbar-image"
              selected={activeTool.type === "image"}
              disabled={isToolButtonDisabled(app, "image")}
            >
              {t("toolBar.image")}
            </DropdownMenu.Item>
          )}
        </DropdownMenu.Content>
      </DropdownMenu>
      <div className="App-toolbar__divider" />
      <ObjectsSnapModeButton actionManager={actionManager} app={app} />
    </div>
  );
};
