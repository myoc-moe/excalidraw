import clsx from "clsx";
import { useState } from "react";

import { CANVAS_SEARCH_TAB, DEFAULT_SIDEBAR } from "@excalidraw/common";

import {
  actionToggleObjectsSnapMode,
  actionToggleSearchMenu,
} from "../actions";
import {
  getBindingLabels,
  getShortcutFromShortcutName,
} from "../actions/shortcuts";
import { t } from "../i18n";

import { useEditorInterface, useKeymap, useStylesPanelMode } from "./App";
import { HintViewer } from "./HintViewer";
import { Island } from "./Island";
import { PenModeButton } from "./PenModeButton";
import Stack from "./Stack";
import DropdownMenu from "./dropdownMenu/DropdownMenu";
import { IconButton } from "./IconButton";
import {
  LassoIcon,
  laserPointerToolIcon,
  DotsIcon,
  eyeDropperIcon,
  LockedIcon,
  magnetIcon,
  searchIcon,
  UnlockedIcon,
} from "./icons";
import {
  EraserToolButton,
  FreedrawToolButton,
  getToolShortcut,
  HandToolButton,
  isToolButtonDisabled,
  LassoToolButton,
  MYOC_EXTRA_TOOL_TYPES,
  SelectionToolButton,
  SelectionToolPopover,
  ImageToolButton,
  TextToolButton,
  TOOLS,
} from "./Tools";

import type {
  AppClassProperties,
  AppProps,
  AppState,
  UIAppState,
} from "../types";
import type { ActionManager } from "../actions/manager";
import type { ToolbarToolType } from "./Tools";

export type ExcalidrawToolbarOverflowItemName =
  | ToolbarToolType
  | "objectsSnapMode"
  | "strokeEyedropper";

const isToolHiddenByOptions = (
  type: ToolbarToolType,
  UIOptions: AppProps["UIOptions"],
) => type === "image" && UIOptions.tools?.image === false;

const ExtraToolsDropdownItem = ({
  app,
  activeTool,
  type,
  shortcut,
}: {
  app: AppClassProperties;
  activeTool: UIAppState["activeTool"];
  type: ToolbarToolType;
  shortcut?: string;
}) => {
  const keymap = useKeymap();
  return (
    <DropdownMenu.Item
      onSelect={() => app.setActiveTool({ type })}
      icon={TOOLS[type].icon as React.ReactElement}
      data-testid={`toolbar-${type}`}
      selected={activeTool.type === type}
      shortcut={shortcut ?? getToolShortcut(type, keymap)}
      disabled={isToolButtonDisabled(app, type)}
    >
      {t(`toolBar.${type}`)}
    </DropdownMenu.Item>
  );
};

const LockActiveToolDropdownItem = ({ app }: { app: AppClassProperties }) => {
  const keymap = useKeymap();
  return (
    <DropdownMenu.Item
      onSelect={() => app.toggleLock()}
      icon={app.state.activeTool.locked ? LockedIcon : UnlockedIcon}
      data-testid="toolbar-lock"
      selected={app.state.activeTool.locked}
      shortcut={getShortcutFromShortcutName("toolLock", undefined, keymap)}
    >
      {t("toolBar.lock-short")}
    </DropdownMenu.Item>
  );
};

const ObjectsSnapModeDropdownItem = ({
  actionManager,
  app,
}: {
  actionManager: ActionManager;
  app: AppClassProperties;
}) => {
  const keymap = useKeymap();
  if (!actionManager.isActionEnabled(actionToggleObjectsSnapMode)) {
    return null;
  }

  const shortcut = getShortcutFromShortcutName(
    "objectsSnapMode",
    undefined,
    keymap,
  );

  return (
    <DropdownMenu.Item
      onSelect={() =>
        actionManager.executeAction(actionToggleObjectsSnapMode, "ui")
      }
      icon={magnetIcon}
      data-testid="toolbar-objects-snap-mode"
      selected={app.state.objectsSnapModeEnabled}
      shortcut={shortcut}
    >
      {t("buttons.objectsSnapMode")}
    </DropdownMenu.Item>
  );
};

export const ObjectsSnapModeButton = ({
  actionManager,
  app,
}: {
  actionManager: ActionManager;
  app: AppClassProperties;
}) => {
  const keymap = useKeymap();
  if (!actionManager.isActionEnabled(actionToggleObjectsSnapMode)) {
    return null;
  }

  const label = t("buttons.objectsSnapMode");
  const shortcut = getShortcutFromShortcutName(
    "objectsSnapMode",
    undefined,
    keymap,
  );

  return (
    <IconButton
      type="toggle"
      icon={magnetIcon}
      checked={app.state.objectsSnapModeEnabled}
      title={`${label} - ${shortcut}`}
      aria-label={label}
      aria-keyshortcuts={shortcut}
      data-testid="toolbar-objects-snap-mode"
      onSelect={() =>
        actionManager.executeAction(actionToggleObjectsSnapMode, "ui")
      }
    />
  );
};

const SearchMenuDropdownItem = ({
  actionManager,
  appState,
}: {
  actionManager: ActionManager;
  appState: UIAppState;
}) => {
  const label = t("search.title");
  const keymap = useKeymap();
  const shortcut = getShortcutFromShortcutName("searchMenu", undefined, keymap);

  return (
    <DropdownMenu.Item
      onSelect={() => actionManager.executeAction(actionToggleSearchMenu, "ui")}
      icon={searchIcon}
      data-testid="toolbar-search-menu"
      selected={
        appState.openSidebar?.name === DEFAULT_SIDEBAR.name &&
        appState.openSidebar.tab === CANVAS_SEARCH_TAB
      }
      shortcut={shortcut}
    >
      {label}
    </DropdownMenu.Item>
  );
};

export const StrokeEyeDropperButton = ({
  app,
  hideShortcut,
}: {
  app: AppClassProperties;
  hideShortcut?: boolean;
}) => {
  const keymap = useKeymap();
  const shortcut = hideShortcut
    ? undefined
    : getBindingLabels("editor:eyeDropperStroke", keymap)[0];
  return (
    <IconButton
      type="button"
      icon={eyeDropperIcon}
      title={
        shortcut
          ? `${t("labels.eyeDropper")} - ${shortcut}`
          : t("labels.eyeDropper")
      }
      aria-label={t("labels.eyeDropper")}
      aria-keyshortcuts={shortcut}
      keyBindingLabel={shortcut?.length === 1 ? shortcut : undefined}
      data-testid="toolbar-eyedropper"
      onClick={() =>
        app.openEyeDropper({ type: "stroke", swapPreviewOnAlt: false })
      }
    />
  );
};

export const ExtraToolsDropdown = ({
  app,
  activeTool,
  setAppState,
  UIOptions,
  actionManager,
  overflowItems = [],
}: {
  app: AppClassProperties;
  activeTool: UIAppState["activeTool"];
  setAppState: React.Component<any, AppState>["setState"];
  UIOptions: AppProps["UIOptions"];
  actionManager: ActionManager;
  overflowItems?: readonly ExcalidrawToolbarOverflowItemName[];
}) => {
  const keymap = useKeymap();
  const [isExtraToolsMenuOpen, setIsExtraToolsMenuOpen] = useState(false);
  const isFullStylesPanel = useStylesPanelMode() === "full";
  const laserToolSelected = activeTool.type === "laser";
  const lassoToolSelected =
    isFullStylesPanel &&
    activeTool.type === "lasso" &&
    app.state.preferredSelectionTool.type !== "lasso";
  const extraToolSelected = MYOC_EXTRA_TOOL_TYPES.includes(
    activeTool.type as typeof MYOC_EXTRA_TOOL_TYPES[number],
  );
  const overflowItemSelected = overflowItems.some((item) =>
    item === "objectsSnapMode"
      ? app.state.objectsSnapModeEnabled
      : item !== "strokeEyedropper" && activeTool.type === item,
  );

  const renderOverflowItems = () =>
    overflowItems.map((item) => {
      if (item === "objectsSnapMode") {
        return (
          <ObjectsSnapModeDropdownItem
            key={item}
            actionManager={actionManager}
            app={app}
          />
        );
      }

      if (item === "strokeEyedropper") {
        return (
          <DropdownMenu.Item
            key={item}
            onSelect={() =>
              app.openEyeDropper({ type: "stroke", swapPreviewOnAlt: false })
            }
            icon={eyeDropperIcon}
            data-testid="toolbar-eyedropper"
            shortcut={getBindingLabels("editor:eyeDropperStroke", keymap)[0]}
          >
            {t("labels.eyeDropper")}
          </DropdownMenu.Item>
        );
      }

      return (
        <ExtraToolsDropdownItem
          key={item}
          app={app}
          activeTool={activeTool}
          type={item}
        />
      );
    });

  return (
    <DropdownMenu open={isExtraToolsMenuOpen}>
      <DropdownMenu.Trigger
        className={clsx("App-toolbar__extra-tools-trigger", {
          "App-toolbar__extra-tools-trigger--selected":
            extraToolSelected ||
            overflowItemSelected ||
            lassoToolSelected ||
            // in collab we're already highlighting the laser button
            // outside toolbar, so let's not highlight extra-tools button
            // on top of it
            (laserToolSelected && !app.props.isCollaborating),
        })}
        onToggle={() => {
          setIsExtraToolsMenuOpen(!isExtraToolsMenuOpen);
          setAppState({ openMenu: null, openPopup: null });
        }}
        title={t("toolBar.extraTools")}
      >
        {extraToolSelected
          ? TOOLS[activeTool.type as ToolbarToolType].icon
          : laserToolSelected && !app.props.isCollaborating
          ? laserPointerToolIcon
          : lassoToolSelected
          ? LassoIcon
          : DotsIcon}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content
        onClickOutside={() => setIsExtraToolsMenuOpen(false)}
        onSelect={() => setIsExtraToolsMenuOpen(false)}
        className="App-toolbar__extra-tools-dropdown"
      >
        <>
          {renderOverflowItems()}
          {overflowItems.length > 0 && (
            <div className="App-toolbar__dropdown-divider" />
          )}
          {isFullStylesPanel && (
            <DropdownMenu.Item
              onSelect={() => app.setActiveTool({ type: "lasso" })}
              icon={LassoIcon}
              data-testid="toolbar-lasso"
              selected={lassoToolSelected}
              disabled={isToolButtonDisabled(app, "lasso")}
            >
              {t("toolBar.lasso")}
            </DropdownMenu.Item>
          )}
          {MYOC_EXTRA_TOOL_TYPES.filter(
            (type) =>
              !isToolHiddenByOptions(type, UIOptions) &&
              !overflowItems.includes(type),
          ).map((type) => (
            <ExtraToolsDropdownItem
              key={type}
              app={app}
              activeTool={activeTool}
              type={type}
            />
          ))}
          <div className="App-toolbar__dropdown-divider" />
          <SearchMenuDropdownItem
            actionManager={actionManager}
            appState={app.state}
          />
          {app.props.activeTool == null && (
            <LockActiveToolDropdownItem app={app} />
          )}
        </>
      </DropdownMenu.Content>
    </DropdownMenu>
  );
};

/** the main (desktop/tablet) toolbar island */
export const Toolbar = ({
  app,
  appState,
  setAppState,
  UIOptions,
  actionManager,
  onPenModeToggle,
  onLockToggle,
  heading,
  showPenMode = true,
}: {
  app: AppClassProperties;
  appState: UIAppState;
  setAppState: React.Component<any, AppState>["setState"];
  UIOptions: AppProps["UIOptions"];
  actionManager: ActionManager;
  onPenModeToggle: AppClassProperties["togglePenMode"];
  onLockToggle: () => void;
  heading: React.ReactNode;
  showPenMode?: boolean;
}) => {
  const editorInterface = useEditorInterface();
  const isCompactStylesPanel = useStylesPanelMode() === "compact";

  const activeTool = appState.activeTool;
  const toolProps = { app, activeTool };

  const selectionTool = isCompactStylesPanel ? (
    <SelectionToolPopover {...toolProps} setAppState={setAppState} />
  ) : appState.preferredSelectionTool.type === "lasso" ? (
    <LassoToolButton {...toolProps} />
  ) : (
    <SelectionToolButton {...toolProps} />
  );

  return (
    <Island
      padding={1}
      className={clsx("App-toolbar", {
        "zen-mode": appState.zenModeEnabled,
        "App-toolbar--compact": isCompactStylesPanel,
      })}
    >
      <HintViewer
        appState={appState}
        isMobile={editorInterface.formFactor === "phone"}
        editorInterface={editorInterface}
        app={app}
      />
      {heading}
      <Stack.Row gap={isCompactStylesPanel ? 0.5 : 1}>
        {/* in compact UI the pen mode button is rendered as a separate
            floating button below the compact actions menu */}
        {!isCompactStylesPanel && showPenMode && (
          <PenModeButton
            checked={appState.penMode}
            onChange={() => onPenModeToggle(null)}
            title={t("toolBar.penMode")}
            penDetected={appState.penDetected}
          />
        )}
        <HandToolButton {...toolProps} />
        {selectionTool}
        <>
          <FreedrawToolButton {...toolProps} />
          <TextToolButton {...toolProps} />
          <StrokeEyeDropperButton app={app} />
          {UIOptions.tools?.image !== false && (
            <ImageToolButton {...toolProps} />
          )}
          <EraserToolButton {...toolProps} />
        </>

        <div className="App-toolbar__divider" />

        <ExtraToolsDropdown
          app={app}
          activeTool={activeTool}
          setAppState={setAppState}
          UIOptions={UIOptions}
          actionManager={actionManager}
        />
        <div className="App-toolbar__divider" />
        <ObjectsSnapModeButton actionManager={actionManager} app={app} />
      </Stack.Row>
    </Island>
  );
};
