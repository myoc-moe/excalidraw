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
import { LockButton } from "./LockButton";
import { PenModeButton } from "./PenModeButton";
import Stack from "./Stack";
import DropdownMenu from "./dropdownMenu/DropdownMenu";
import { IconButton } from "./IconButton";
import {
  drawShapeToolIcon,
  EmbedIcon,
  frameToolIcon,
  LassoIcon,
  laserPointerToolIcon,
  bucketFillIcon,
  DotsIcon,
  eyeDropperIcon,
  LockedIcon,
  magnetIcon,
  searchIcon,
  UnlockedIcon,
} from "./icons";
import {
  ArrowToolButton,
  DiamondToolButton,
  EllipseToolButton,
  EraserToolButton,
  FreedrawToolPopover,
  FreedrawToolButton,
  getToolShortcut,
  HandToolButton,
  isToolButtonDisabled,
  LassoToolButton,
  LineToolButton,
  MYOC_SIMPLIFIED_EXTRA_TOOL_TYPES,
  RectangleToolButton,
  SelectionToolButton,
  SelectionToolPopover,
  ImageToolButton,
  StickyNoteToolButton,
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
  isMyocSimplifiedMode,
  actionManager,
  overflowItems = [],
}: {
  app: AppClassProperties;
  activeTool: UIAppState["activeTool"];
  setAppState: React.Component<any, AppState>["setState"];
  UIOptions: AppProps["UIOptions"];
  isMyocSimplifiedMode: boolean;
  actionManager: ActionManager;
  overflowItems?: readonly ExcalidrawToolbarOverflowItemName[];
}) => {
  const keymap = useKeymap();
  const [isExtraToolsMenuOpen, setIsExtraToolsMenuOpen] = useState(false);
  const isFullStylesPanel = useStylesPanelMode() === "full";
  const frameToolSelected = activeTool.type === "frame";
  const drawShapeToolSelected = activeTool.type === "autoshape";
  const laserToolSelected = activeTool.type === "laser";
  const bucketFillToolSelected = activeTool.type === "bucketfill";
  const lassoToolSelected =
    isFullStylesPanel &&
    activeTool.type === "lasso" &&
    app.state.preferredSelectionTool.type !== "lasso";
  const embeddableToolSelected = activeTool.type === "embeddable";
  const myocSimplifiedToolSelected =
    isMyocSimplifiedMode &&
    MYOC_SIMPLIFIED_EXTRA_TOOL_TYPES.includes(
      activeTool.type as typeof MYOC_SIMPLIFIED_EXTRA_TOOL_TYPES[number],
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
            myocSimplifiedToolSelected ||
            overflowItemSelected ||
            frameToolSelected ||
            embeddableToolSelected ||
            (!isMyocSimplifiedMode &&
              isFullStylesPanel &&
              drawShapeToolSelected) ||
            lassoToolSelected ||
            bucketFillToolSelected ||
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
        {myocSimplifiedToolSelected
          ? TOOLS[activeTool.type as ToolbarToolType].icon
          : frameToolSelected
          ? frameToolIcon
          : embeddableToolSelected
          ? EmbedIcon
          : !isMyocSimplifiedMode && isFullStylesPanel && drawShapeToolSelected
          ? drawShapeToolIcon
          : laserToolSelected && !app.props.isCollaborating
          ? laserPointerToolIcon
          : lassoToolSelected
          ? LassoIcon
          : bucketFillToolSelected
          ? bucketFillIcon
          : DotsIcon}
      </DropdownMenu.Trigger>
      <DropdownMenu.Content
        onClickOutside={() => setIsExtraToolsMenuOpen(false)}
        onSelect={() => setIsExtraToolsMenuOpen(false)}
        className="App-toolbar__extra-tools-dropdown"
      >
        {isMyocSimplifiedMode ? (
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
            {MYOC_SIMPLIFIED_EXTRA_TOOL_TYPES.filter(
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
        ) : (
          <>
            <DropdownMenu.Item
              onSelect={() => app.setActiveTool({ type: "frame" })}
              icon={frameToolIcon}
              shortcut={getToolShortcut("frame", keymap)}
              data-testid="toolbar-frame"
              selected={frameToolSelected}
              disabled={isToolButtonDisabled(app, "frame")}
            >
              {t("toolBar.frame")}
            </DropdownMenu.Item>
            <DropdownMenu.Item
              onSelect={() => app.setActiveTool({ type: "embeddable" })}
              icon={EmbedIcon}
              data-testid="toolbar-embeddable"
              selected={embeddableToolSelected}
              disabled={isToolButtonDisabled(app, "embeddable")}
            >
              {t("toolBar.embeddable")}
            </DropdownMenu.Item>
            <DropdownMenu.Item
              onSelect={() => app.setActiveTool({ type: "autoshape" })}
              icon={drawShapeToolIcon}
              shortcut={getToolShortcut("autoshape", keymap)}
              data-testid="toolbar-autoshape"
              selected={drawShapeToolSelected}
              disabled={isToolButtonDisabled(app, "autoshape")}
            >
              {t("toolBar.autoshape")}
            </DropdownMenu.Item>
            <DropdownMenu.Item
              onSelect={() => app.setActiveTool({ type: "laser" })}
              icon={laserPointerToolIcon}
              data-testid="toolbar-laser"
              selected={laserToolSelected}
              disabled={isToolButtonDisabled(app, "laser")}
            >
              {t("toolBar.laser")}
            </DropdownMenu.Item>
            <DropdownMenu.Item
              onSelect={() => app.setActiveTool({ type: "bucketfill" })}
              icon={bucketFillIcon}
              data-testid="toolbar-bucketfill"
              selected={bucketFillToolSelected}
              disabled={isToolButtonDisabled(app, "bucketfill")}
            >
              {t("toolBar.bucketfill")}
            </DropdownMenu.Item>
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
            <div className="App-toolbar__dropdown-divider" />
            {renderOverflowItems()}
            {!overflowItems.includes("objectsSnapMode") && (
              <ObjectsSnapModeDropdownItem
                actionManager={actionManager}
                app={app}
              />
            )}
            <SearchMenuDropdownItem
              actionManager={actionManager}
              appState={app.state}
            />
            {app.props.activeTool == null && (
              <LockActiveToolDropdownItem app={app} />
            )}
          </>
        )}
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
  const isMyocSimplifiedMode = appState.myocSimplifiedMode;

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
        {app.props.activeTool == null && !isMyocSimplifiedMode && (
          <>
            <LockButton
              checked={appState.activeTool.locked}
              onChange={onLockToggle}
              title={t("toolBar.lock")}
              // the active tool — including its lock state — is host-controlled
              disabled={app.props.activeTool != null}
            />

            <div className="App-toolbar__divider" />
          </>
        )}
        <HandToolButton {...toolProps} />
        {selectionTool}
        {isMyocSimplifiedMode ? (
          <>
            <FreedrawToolButton {...toolProps} />
            <TextToolButton {...toolProps} />
            <StrokeEyeDropperButton app={app} />
            {UIOptions.tools?.image !== false && (
              <ImageToolButton {...toolProps} />
            )}
            <EraserToolButton {...toolProps} />
          </>
        ) : (
          <>
            <RectangleToolButton {...toolProps} />
            <DiamondToolButton {...toolProps} />
            <EllipseToolButton {...toolProps} />
            <ArrowToolButton {...toolProps} />
            <LineToolButton {...toolProps} />
            {isCompactStylesPanel ? (
              <FreedrawToolPopover {...toolProps} />
            ) : (
              <FreedrawToolButton {...toolProps} />
            )}
            <TextToolButton {...toolProps} />
            <StickyNoteToolButton {...toolProps} />
            {UIOptions.tools?.image !== false && (
              <ImageToolButton {...toolProps} />
            )}
            <EraserToolButton {...toolProps} />
          </>
        )}

        <div className="App-toolbar__divider" />

        <ExtraToolsDropdown
          app={app}
          activeTool={activeTool}
          setAppState={setAppState}
          UIOptions={UIOptions}
          isMyocSimplifiedMode={isMyocSimplifiedMode}
          actionManager={actionManager}
        />
        {isMyocSimplifiedMode && (
          <>
            <div className="App-toolbar__divider" />
            <ObjectsSnapModeButton actionManager={actionManager} app={app} />
          </>
        )}
      </Stack.Row>
    </Island>
  );
};
