import clsx from "clsx";
import React from "react";

import {
  CLASSES,
  TOOL_TYPE,
  arrayToMap,
  isShallowEqual,
} from "@excalidraw/common";

import { getColorUpdate, mutateElement, ShapeCache } from "@excalidraw/element";

import { showSelectedShapeActions } from "@excalidraw/element";

import type { NonDeletedExcalidrawElement } from "@excalidraw/element/types";

import {
  actionShortcuts,
  actionToggleMinimap,
  actionToggleStats,
} from "../actions";
import { TunnelsContext, useInitializeTunnels } from "../context/tunnels";
import { UIAppStateContext } from "../context/ui-appState";
import { useAtom } from "../editor-jotai";

import { t } from "../i18n";
import { getScrollToContentState, getSelectedElements } from "../scene";
import {
  getColorTargetAppStateUpdates,
  resolveColorTarget,
  type ColorDefaultKey,
} from "../actions/colorTargets";

import {
  ExitZenModeButton,
  SelectedShapeActions,
  CompactShapeActions,
  ZoomActions,
} from "./Actions";
import { LoadingMessage } from "./LoadingMessage";
import { MobileMenu } from "./MobileMenu";
import { PasteChartDialog } from "./PasteChartDialog";
import { Section } from "./Section";
import Stack from "./Stack";
import { UserList } from "./UserList";
import { PenModeButton } from "./PenModeButton";
import { Minimap, MINIMAP_RESERVED_HEIGHT } from "./Minimap/Minimap";
import MainMenu from "./main-menu/MainMenu";
import { useAppProps, useEditorInterface, useStylesPanelMode } from "./App";
import { OverwriteConfirmDialog } from "./OverwriteConfirm/OverwriteConfirm";
import { Stats } from "./Stats";
import ElementLinkDialog from "./ElementLinkDialog";
import { ErrorDialog } from "./ErrorDialog";
import { EyeDropper, activeEyeDropperAtom } from "./EyeDropper";
import { GifPlaybackControls } from "./GifPlaybackControls";
import { HelpDialog } from "./HelpDialog";
import { HintViewer } from "./HintViewer";
import { ImageExportDialog } from "./ImageExportDialog";
import { Island } from "./Island";
import { DefaultSidebar } from "./DefaultSidebar";
import { JSONExportDialog } from "./JSONExportDialog";
import { LaserPointerButton } from "./LaserPointerButton";
import { Toast } from "./Toast";
import { Toolbar } from "./Toolbar";
import { HelpButton } from "./HelpButton";
import { Tooltip } from "./Tooltip";
import {
  UIRegionLayout,
  getUIFormFactorLayout,
  type UIRegionLayoutItem,
} from "./UIRegionLayout";
import {
  ViewportStatusBadge,
  ViewportStatusBorder,
} from "./ViewportStatusFrame/ViewportStatusFrame";

import "./LayerUI.scss";
import "./Toolbar.scss";

import type { ActionManager } from "../actions/manager";

import type { Language } from "../i18n";
import type {
  AppProps,
  AppState,
  ExcalidrawProps,
  BinaryFiles,
  UIAppState,
  AppClassProperties,
} from "../types";

const DESKTOP_CANVAS_CONTROLS_ISLAND = {
  id: "desktopCanvasControls",
  className: "desktop-canvas-controls",
  padding: 0.75,
  gap: 6,
};

interface LayerUIProps {
  actionManager: ActionManager;
  appState: UIAppState;
  files: BinaryFiles;
  canvas: HTMLCanvasElement;
  setAppState: React.Component<any, AppState>["setState"];
  elements: readonly NonDeletedExcalidrawElement[];
  onLockToggle: () => void;
  onPenModeToggle: AppClassProperties["togglePenMode"];
  showExitZenModeBtn: boolean;
  langCode: Language["code"];
  renderTopLeftUI?: ExcalidrawProps["renderTopLeftUI"];
  renderTopRightUI?: ExcalidrawProps["renderTopRightUI"];
  renderCustomStats?: ExcalidrawProps["renderCustomStats"];
  UIOptions: AppProps["UIOptions"];
  onExportImage: AppClassProperties["onExportImage"];
  renderWelcomeScreen: boolean;
  children?: React.ReactNode;
  app: AppClassProperties;
  defaultUIEnabled: boolean;
  zoomUIEnabled: boolean;
  scrollBackToContentUIEnabled: boolean;
  isCollaborating: boolean;
  generateLinkForSelection?: AppProps["generateLinkForSelection"];
  currentUserControls?: ExcalidrawProps["currentUserControls"];
  uiLayout?: ExcalidrawProps["uiLayout"];
}

/**
 * The space (px) the floating pen mode button of the compact UI takes up
 * below the styles panel: the button (`--lg-button-size`) + the gap above.
 */
const PEN_MODE_BUTTON_RESERVED_HEIGHT = 54;

const DefaultMainMenu: React.FC<{
  UIOptions: AppProps["UIOptions"];
}> = ({ UIOptions }) => {
  return (
    <MainMenu __fallback>
      <MainMenu.DefaultItems.LoadScene />
      <MainMenu.DefaultItems.SaveToActiveFile />
      {/* FIXME we should to test for this inside the item itself */}
      {UIOptions.canvasActions.export && <MainMenu.DefaultItems.Export />}
      {/* FIXME we should to test for this inside the item itself */}
      {UIOptions.canvasActions.saveAsImage && (
        <MainMenu.DefaultItems.SaveAsImage />
      )}
      <MainMenu.DefaultItems.SearchMenu />
      <MainMenu.DefaultItems.Help />
      <MainMenu.Separator />
      <MainMenu.Group title="Excalidraw links">
        <MainMenu.DefaultItems.Socials />
      </MainMenu.Group>
      <MainMenu.Separator />
      <MainMenu.DefaultItems.ToggleTheme allowSystemTheme={false} />
      <MainMenu.DefaultItems.ChangeCanvasBackground />
    </MainMenu>
  );
};

const DefaultOverwriteConfirmDialog = () => {
  return (
    <OverwriteConfirmDialog __fallback>
      <OverwriteConfirmDialog.Actions.SaveToDisk />
      <OverwriteConfirmDialog.Actions.ExportToImage />
    </OverwriteConfirmDialog>
  );
};

const LayerUI = ({
  actionManager,
  appState,
  files,
  setAppState,
  elements,
  canvas,
  onLockToggle,
  onPenModeToggle,
  showExitZenModeBtn,
  renderTopLeftUI,
  renderTopRightUI,
  renderCustomStats,
  UIOptions,
  onExportImage,
  renderWelcomeScreen,
  children,
  app,
  defaultUIEnabled,
  zoomUIEnabled,
  scrollBackToContentUIEnabled,
  isCollaborating,
  generateLinkForSelection,
  currentUserControls,
  uiLayout,
}: LayerUIProps) => {
  const editorInterface = useEditorInterface();
  const formFactorLayout = getUIFormFactorLayout(uiLayout, editorInterface);
  const appProps = useAppProps();
  const stylesPanelMode = useStylesPanelMode();
  const isCompactStylesPanel = stylesPanelMode === "compact";
  const tunnels = useInitializeTunnels();

  const spacing = isCompactStylesPanel
    ? {
        menuTopGap: 4,
        toolbarColGap: 4,
        toolbarRowGap: 1,
        toolbarInnerRowGap: 0.5,
        islandPadding: 1,
      }
    : {
        menuTopGap: 6,
        toolbarColGap: 4,
        toolbarRowGap: 1,
        toolbarInnerRowGap: 1,
        islandPadding: 1,
      };

  const TunnelsJotaiProvider = tunnels.tunnelsJotai.Provider;

  const [eyeDropperState, setEyeDropperState] = useAtom(activeEyeDropperAtom);

  const renderJSONExportDialog = () => {
    if (!UIOptions.canvasActions.export) {
      return null;
    }

    return (
      <JSONExportDialog
        elements={elements}
        appState={appState}
        files={files}
        actionManager={actionManager}
        exportOpts={UIOptions.canvasActions.export}
        canvas={canvas}
        setAppState={setAppState}
      />
    );
  };

  const renderImageExportDialog = () => {
    if (
      !UIOptions.canvasActions.saveAsImage ||
      appState.openDialog?.name !== "imageExport"
    ) {
      return null;
    }

    return (
      <ImageExportDialog
        elements={elements}
        appState={appState}
        files={files}
        actionManager={actionManager}
        onExportImage={onExportImage}
        onCloseRequest={() => setAppState({ openDialog: null })}
        name={app.getName()}
      />
    );
  };

  const minimapUIEnabled = actionManager.isActionEnabled(actionToggleMinimap);

  const renderCanvasActions = (includeSidebarTrigger = true) => (
    <div className="excalidraw-ui-top-left" style={{ position: "relative" }}>
      <tunnels.MainMenuTunnel.Out />
      {includeSidebarTrigger && <tunnels.DefaultSidebarTriggerTunnel.Out />}
      {renderWelcomeScreen && <tunnels.WelcomeScreenMenuHintTunnel.Out />}
    </div>
  );

  const renderSelectedShapeActions = () => {
    // we want to make sure this doesn't overflow so subtracting the
    // approximate height of hamburgerMenu + footer
    let stylesPanelMaxHeight = appState.height - 166;
    // the minimap sits above the footer, in the way of this column
    if (minimapUIEnabled && appState.minimapEnabled) {
      stylesPanelMaxHeight -= MINIMAP_RESERVED_HEIGHT;
      // ...which, in compact UI, ends with the pen mode button (see below)
      if (
        isCompactStylesPanel &&
        appState.penDetected &&
        !appState.viewModeEnabled
      ) {
        stylesPanelMaxHeight -= PEN_MODE_BUTTON_RESERVED_HEIGHT;
      }
    }

    return (
      <Section
        heading="selectedShapeActions"
        className={clsx("selected-shape-actions zen-mode-transition", {
          "transition-left": appState.zenModeEnabled,
        })}
      >
        {isCompactStylesPanel ? (
          <Island
            className={clsx("compact-shape-actions-island")}
            padding={0}
            style={{
              maxHeight: `${stylesPanelMaxHeight}px`,
            }}
          >
            <CompactShapeActions
              appState={appState}
              elementsMap={app.scene.getNonDeletedElementsMap()}
              renderAction={actionManager.renderAction}
              app={app}
              setAppState={setAppState}
            />
          </Island>
        ) : (
          <Island
            className={CLASSES.SHAPE_ACTIONS_MENU}
            padding={2}
            style={{
              maxHeight: `${stylesPanelMaxHeight}px`,
            }}
          >
            <SelectedShapeActions
              appState={appState}
              elementsMap={app.scene.getNonDeletedElementsMap()}
              renderAction={actionManager.renderAction}
              app={app}
            />
          </Island>
        )}
      </Section>
    );
  };

  const shouldRenderSelectedShapeActions =
    defaultUIEnabled && showSelectedShapeActions(appState, elements);
  const shouldShowStats =
    defaultUIEnabled &&
    appState.stats.open &&
    !appState.zenModeEnabled &&
    !appState.viewModeEnabled &&
    appState.openDialog?.name !== "elementLinkSelector";

  const renderStylePanel = () =>
    defaultUIEnabled && shouldRenderSelectedShapeActions ? (
      <Stack.Col gap={spacing.menuTopGap}>
        <div
          className={clsx("selected-shape-actions-container", {
            "selected-shape-actions-container--compact": isCompactStylesPanel,
          })}
        >
          {renderSelectedShapeActions()}
        </div>
      </Stack.Col>
    ) : null;

  const renderToolbar = (showPenMode = true) => {
    if (
      !defaultUIEnabled ||
      (!appState.viewModeEnabled &&
        appState.openDialog?.name === "elementLinkSelector")
    ) {
      return null;
    }
    return (
      <>
        {defaultUIEnabled && appState.viewModeEnabled && (
          <div className="view-mode-hint">
            <HintViewer
              appState={appState}
              isMobile={false}
              editorInterface={editorInterface}
              app={app}
            />
          </div>
        )}
        {defaultUIEnabled &&
          !appState.viewModeEnabled &&
          appState.openDialog?.name !== "elementLinkSelector" && (
            <Section heading="shapes" className="shapes-section">
              {(heading: React.ReactNode) => (
                <div style={{ position: "relative" }}>
                  {renderWelcomeScreen && (
                    <tunnels.WelcomeScreenToolbarHintTunnel.Out />
                  )}
                  <Stack.Col gap={spacing.toolbarColGap} align="start">
                    <Stack.Row
                      gap={spacing.toolbarRowGap}
                      className={clsx("App-toolbar-container", {
                        "zen-mode": appState.zenModeEnabled,
                      })}
                    >
                      <Toolbar
                        app={app}
                        appState={appState}
                        setAppState={setAppState}
                        UIOptions={UIOptions}
                        actionManager={actionManager}
                        onPenModeToggle={onPenModeToggle}
                        onLockToggle={onLockToggle}
                        heading={heading}
                        showPenMode={showPenMode}
                      />
                      {isCollaborating && (
                        <Island
                          style={{
                            alignSelf: "center",
                            height: "fit-content",
                          }}
                        >
                          <LaserPointerButton
                            title={t("toolBar.laser")}
                            checked={
                              appState.activeTool.type === TOOL_TYPE.laser
                            }
                            onChange={() =>
                              app.setActiveTool({ type: TOOL_TYPE.laser })
                            }
                            isMobile
                          />
                        </Island>
                      )}
                    </Stack.Row>
                  </Stack.Col>
                </div>
              )}
            </Section>
          )}
      </>
    );
  };

  const renderCollaborators = () => (
    <div className="layer-ui__wrapper__top-right">
      {defaultUIEnabled && appState.collaborators.size > 0 && (
        <UserList
          collaborators={appState.collaborators}
          userToFollow={appProps.userToFollow?.socketId || null}
          currentUserControls={currentUserControls}
        />
      )}
    </div>
  );

  const renderStats = () =>
    shouldShowStats ? (
      <Stats
        app={app}
        onClose={() => actionManager.executeAction(actionToggleStats)}
        renderCustomStats={renderCustomStats}
      />
    ) : null;

  const renderFooterCenter = () => <tunnels.FooterCenterTunnel.Out />;

  const renderHelp = () => (
    <div className="layer-ui__wrapper__footer-right">
      <div style={{ position: "relative" }}>
        {renderWelcomeScreen && <tunnels.WelcomeScreenHelpHintTunnel.Out />}
        {defaultUIEnabled && (
          <HelpButton
            onClick={() => actionManager.executeAction(actionShortcuts)}
          />
        )}
      </div>
    </div>
  );

  const renderConfiguredLayout = () => {
    const penModeIsConfigurable =
      formFactorLayout?.items?.penMode !== undefined;
    const sidebarTriggerIsSeparate =
      formFactorLayout?.items?.sidebarTrigger !== undefined ||
      formFactorLayout?.items?.mainMenu?.visible === false;
    const items: UIRegionLayoutItem[] = [
      {
        id: "hostTopLeftUI" as const,
        defaultRegion: "topLeft" as const,
        defaultOrder: -10,
        content: renderTopLeftUI?.(false, appState),
      },
      {
        id: "mainMenu" as const,
        defaultRegion: "topLeft" as const,
        content: renderCanvasActions(!sidebarTriggerIsSeparate),
      },
      {
        id: "sidebarTrigger" as const,
        defaultRegion: "topLeft" as const,
        defaultOrder: 2,
        content: sidebarTriggerIsSeparate ? (
          <div
            className="excalidraw-ui-top-left"
            style={{ position: "relative" }}
          >
            <tunnels.DefaultSidebarTriggerTunnel.Out />
          </div>
        ) : null,
      },
      {
        id: "stylesPanel" as const,
        defaultRegion: "middleLeft" as const,
        content: renderStylePanel(),
      },
      {
        id: "toolbar" as const,
        defaultRegion: "topCenter" as const,
        content: renderToolbar(!penModeIsConfigurable),
      },
      {
        id: "hostTopRightUI" as const,
        defaultRegion: "topRight" as const,
        defaultOrder: -10,
        content: renderTopRightUI?.(false, appState),
      },
      {
        id: "collaborators" as const,
        defaultRegion: "topRight" as const,
        content: renderCollaborators(),
      },
      {
        id: "stats" as const,
        defaultRegion: "topRight" as const,
        content: renderStats(),
      },
      {
        id: "viewMode" as const,
        defaultRegion: "bottomLeft" as const,
        islandGroup: DESKTOP_CANVAS_CONTROLS_ISLAND,
        content:
          defaultUIEnabled && !appState.viewModeOnly ? (
            <Tooltip
              label={
                appState.viewModeEnabled ? "Edit mode" : t("labels.viewMode")
              }
            >
              <div className="view-mode-button">
                {actionManager.renderAction("viewMode")}
              </div>
            </Tooltip>
          ) : null,
      },
      {
        id: "smartZoom" as const,
        defaultRegion: "bottomLeft" as const,
        islandGroup: DESKTOP_CANVAS_CONTROLS_ISLAND,
        content: defaultUIEnabled ? (
          <Tooltip label={t("buttons.smartZoom")}>
            <div className="smart-zoom-button">
              {actionManager.renderAction("smartZoom")}
            </div>
          </Tooltip>
        ) : null,
      },
      {
        id: "zoom" as const,
        defaultRegion: "bottomLeft" as const,
        islandGroup: DESKTOP_CANVAS_CONTROLS_ISLAND,
        content:
          (zoomUIEnabled || minimapUIEnabled) && app.isNavigationEnabled() ? (
            <>
              {minimapUIEnabled && appState.minimapEnabled && <Minimap />}
              <ZoomActions
                actionManager={actionManager}
                zoomUIEnabled={zoomUIEnabled}
                minimapUIEnabled={minimapUIEnabled}
                zenModeEnabled={false}
              />
            </>
          ) : null,
      },
      {
        id: "undo" as const,
        defaultRegion: "bottomLeft" as const,
        islandGroup: DESKTOP_CANVAS_CONTROLS_ISLAND,
        content:
          defaultUIEnabled && !appState.viewModeEnabled ? (
            <div className="undo-button-container">
              {actionManager.renderAction("undo")}
            </div>
          ) : null,
      },
      {
        id: "redo" as const,
        defaultRegion: "bottomLeft" as const,
        islandGroup: DESKTOP_CANVAS_CONTROLS_ISLAND,
        content:
          defaultUIEnabled && !appState.viewModeEnabled ? (
            <div className="redo-button-container">
              {actionManager.renderAction("redo")}
            </div>
          ) : null,
      },
      {
        id: "help" as const,
        defaultRegion: "bottomRight" as const,
        content: renderHelp(),
      },
      {
        id: "penMode" as const,
        defaultRegion: isCompactStylesPanel
          ? ("topLeft" as const)
          : ("topRight" as const),
        content:
          defaultUIEnabled &&
          !appState.viewModeEnabled &&
          (penModeIsConfigurable ||
            (isCompactStylesPanel && shouldRenderSelectedShapeActions)) ? (
            <PenModeButton
              checked={appState.penMode}
              onChange={() => onPenModeToggle(null)}
              title={t("toolBar.penMode")}
              isMobile
              penDetected={appState.penDetected}
            />
          ) : null,
      },
    ];

    return (
      <UIRegionLayout
        items={items}
        layout={formFactorLayout}
        app={app}
        appState={appState}
        editorInterface={editorInterface}
        className="ui-layout--desktop"
        legacyBottomCenter={renderFooterCenter()}
      />
    );
  };

  const renderSidebars = () => <DefaultSidebar />;
  const isSidebarDockedAndFits = false;

  const layerUIJSX = (
    <>
      {/* ------------------------- tunneled UI ---------------------------- */}
      {/* make sure we render host app components first so that we can detect
          them first on initial render to optimize layout shift */}
      {children}
      {/* Fallback entry points are the default UI. Host components above keep
          rendering into the outlets below even when defaults are disabled. */}
      {defaultUIEnabled && (
        <>
          <DefaultMainMenu UIOptions={UIOptions} />
        </>
      )}
      {/* Keep supporting surfaces available to host-supplied UI, including
          MainMenu.DefaultItems. */}
      <DefaultOverwriteConfirmDialog />
      {/* ------------------------------------------------------------------ */}

      {defaultUIEnabled && appState.isLoading && <LoadingMessage delay={250} />}
      {defaultUIEnabled && appState.errorMessage && (
        <ErrorDialog onClose={() => setAppState({ errorMessage: null })}>
          {appState.errorMessage}
        </ErrorDialog>
      )}
      {defaultUIEnabled &&
        eyeDropperState &&
        editorInterface.formFactor !== "phone" && (
          <EyeDropper
            colorPickerType={eyeDropperState.colorPickerType}
            onCancel={() => {
              setEyeDropperState(null);
            }}
            onChange={(
              colorPickerType,
              color,
              selectedElements,
              { altKey },
            ) => {
              if (
                colorPickerType !== "elementBackground" &&
                colorPickerType !== "elementStroke"
              ) {
                return;
              }

              const property =
                altKey && eyeDropperState.swapPreviewOnAlt
                  ? colorPickerType === "elementBackground"
                    ? "strokeColor"
                    : "backgroundColor"
                  : colorPickerType === "elementBackground"
                  ? "backgroundColor"
                  : "strokeColor";

              if (selectedElements.length) {
                const elementsMap = arrayToMap(elements);
                // a note's visible text is its label, so stroke picks
                // include bound labels
                const targets = getSelectedElements(elements, appState, {
                  includeBoundTextElement: property === "strokeColor",
                });
                for (const element of targets) {
                  mutateElement(
                    element,
                    elementsMap,
                    getColorUpdate(element, property, color, elementsMap),
                  );
                  ShapeCache.delete(element);
                }
                app.scene.triggerUpdate();
              } else {
                setAppState(
                  getColorTargetAppStateUpdates(
                    resolveColorTarget(appState, elements, property),
                    color,
                  ) as Pick<AppState, ColorDefaultKey>,
                );
              }
            }}
            onSelect={(color, event) => {
              setEyeDropperState((state) => {
                return state?.keepOpenOnAlt && event.altKey ? state : null;
              });
              eyeDropperState?.onSelect?.(color, event);
            }}
          />
        )}
      {appState.openDialog?.name === "help" && (
        <HelpDialog
          onClose={() => {
            setAppState({ openDialog: null });
          }}
        />
      )}
      {defaultUIEnabled && appState.openDialog?.name === "elementLinkSelector" && (
        <ElementLinkDialog
          sourceElementId={appState.openDialog.sourceElementId}
          onClose={() => {
            setAppState({
              openDialog: null,
            });
          }}
          scene={app.scene}
          appState={appState}
          generateLinkForSelection={generateLinkForSelection}
        />
      )}
      <tunnels.OverwriteConfirmDialogTunnel.Out />
      {renderImageExportDialog()}
      {renderJSONExportDialog()}
      {defaultUIEnabled && appState.openDialog?.name === "charts" && (
        <PasteChartDialog
          data={appState.openDialog.data}
          rawText={appState.openDialog.rawText}
          onClose={() =>
            setAppState({
              openDialog: null,
            })
          }
        />
      )}
      {defaultUIEnabled && (
        <GifPlaybackControls
          app={app}
          files={files}
          setAppState={setAppState}
        />
      )}
      {editorInterface.formFactor === "phone" && (
        <MobileMenu
          app={app}
          appState={appState}
          elements={elements}
          actionManager={actionManager}
          renderJSONExportDialog={renderJSONExportDialog}
          renderImageExportDialog={renderImageExportDialog}
          setAppState={setAppState}
          onPenModeToggle={onPenModeToggle}
          renderTopLeftUI={renderTopLeftUI}
          renderTopRightUI={renderTopRightUI}
          renderSidebars={renderSidebars}
          renderWelcomeScreen={renderWelcomeScreen}
          defaultUIEnabled={defaultUIEnabled}
          scrollBackToContentUIEnabled={scrollBackToContentUIEnabled}
          uiLayout={uiLayout}
        />
      )}
      {editorInterface.formFactor !== "phone" && (
        <>
          {appProps.viewportStatusFrame?.border && (
            <ViewportStatusBorder
              border={appProps.viewportStatusFrame.border}
              style={
                isSidebarDockedAndFits
                  ? {
                      // flush against the sidebar's own visible edge, not
                      // just the --right-sidebar-width column it reserves
                      // (which includes the sidebar's own outer margin)
                      right: `calc(var(--right-sidebar-width) - var(--space-factor) * 2)`,
                    }
                  : undefined
              }
            />
          )}
          <div
            className="layer-ui__wrapper"
            style={
              isSidebarDockedAndFits
                ? { width: `calc(100% - var(--right-sidebar-width))` }
                : {}
            }
          >
            {renderWelcomeScreen && <tunnels.WelcomeScreenCenterTunnel.Out />}
            {renderConfiguredLayout()}
            {defaultUIEnabled && (
              <ExitZenModeButton showExitZenModeBtn={showExitZenModeBtn} />
            )}
            {(appState.toast ||
              (scrollBackToContentUIEnabled && appState.scrolledOutside) ||
              appProps.viewportStatusFrame?.label) && (
              <div className="floating-status-stack">
                {appState.toast && (
                  <Toast
                    message={appState.toast.message}
                    onClose={() => setAppState({ toast: null })}
                    duration={appState.toast.duration}
                    closable={appState.toast.closable}
                    action={appState.toast.action}
                    timerKey={appState.toast}
                  />
                )}
                {!appState.toast &&
                  scrollBackToContentUIEnabled &&
                  appState.scrolledOutside && (
                    <button
                      type="button"
                      className="scroll-back-to-content"
                      onClick={() => {
                        setAppState((appState) => ({
                          ...getScrollToContentState(elements, appState),
                        }));
                      }}
                    >
                      {t("buttons.scrollBackToContent")}
                    </button>
                  )}
                {appProps.viewportStatusFrame?.label && (
                  <ViewportStatusBadge
                    label={appProps.viewportStatusFrame.label}
                    border={appProps.viewportStatusFrame.border}
                  />
                )}
              </div>
            )}
          </div>
        </>
      )}
      {renderSidebars()}
    </>
  );

  return (
    <UIAppStateContext.Provider value={appState}>
      <TunnelsJotaiProvider>
        <TunnelsContext.Provider value={tunnels}>
          {layerUIJSX}
        </TunnelsContext.Provider>
      </TunnelsJotaiProvider>
    </UIAppStateContext.Provider>
  );
};

const stripIrrelevantAppStateProps = (appState: AppState): UIAppState => {
  const {
    cursorButton,
    scrollX,
    scrollY,
    zoom,
    shouldCacheIgnoreZoom,
    snapLines,
    originSnapOffset,
    suggestedBinding,
    frameToHighlight,
    elementsToHighlight,
    ...ret
  } = appState;
  return ret;
};

const areEqual = (prevProps: LayerUIProps, nextProps: LayerUIProps) => {
  // short-circuit early
  if (prevProps.children !== nextProps.children) {
    return false;
  }

  const { canvas: _pC, appState: prevAppState, ...prev } = prevProps;
  const { canvas: _nC, appState: nextAppState, ...next } = nextProps;

  return (
    isShallowEqual(
      // asserting AppState because we're being passed the whole AppState
      // but resolve to only the UI-relevant props
      stripIrrelevantAppStateProps(prevAppState as AppState),
      stripIrrelevantAppStateProps(nextAppState as AppState),
      {
        selectedElementIds: isShallowEqual,
        selectedGroupIds: isShallowEqual,
      },
    ) && isShallowEqual(prev, next)
  );
};

export default React.memo(LayerUI, areEqual);
