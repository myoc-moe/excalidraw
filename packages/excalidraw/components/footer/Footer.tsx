import clsx from "clsx";

// eslint-disable-next-line @typescript-eslint/no-restricted-imports
import { t } from "@excalidraw/excalidraw/i18n";

import { actionShortcuts } from "../../actions";
import { useTunnels } from "../../context/tunnels";
import { ExitZenModeButton, UndoRedoActions, ZoomActions } from "../Actions";
import { useApp } from "../App";
import { HelpButton } from "../HelpButton";
import { Minimap } from "../Minimap/Minimap";
import { Section } from "../Section";
import Stack from "../Stack";

import { Tooltip } from "../Tooltip";

import type { ActionManager } from "../../actions/manager";
import type { UIAppState } from "../../types";

const Footer = ({
  appState,
  actionManager,
  showExitZenModeBtn,
  renderWelcomeScreen,
  defaultUIEnabled,
  zoomUIEnabled,
  minimapUIEnabled,
}: {
  appState: UIAppState;
  actionManager: ActionManager;
  showExitZenModeBtn: boolean;
  renderWelcomeScreen: boolean;
  defaultUIEnabled: boolean;
  zoomUIEnabled: boolean;
  /** whether the minimap (when toggled on) and its toggle are rendered */
  minimapUIEnabled: boolean;
}) => {
  const { FooterCenterTunnel, WelcomeScreenHelpHintTunnel } = useTunnels();
  const app = useApp();

  return (
    <footer
      role="contentinfo"
      className="layer-ui__wrapper__footer App-menu App-menu_bottom"
    >
      {/* footer-left is not faded out in zen mode: it holds the zoom controls,
          which stay visible (chrome-less). Its children opt in individually. */}
      {(defaultUIEnabled || (zoomUIEnabled && app.isNavigationEnabled())) && (
        <div className="layer-ui__wrapper__footer-left zen-mode-transition">
          {minimapUIEnabled && appState.minimapEnabled && (
            <Minimap
              className={clsx("zen-mode-transition", {
                "layer-ui__wrapper__footer-left--transition-bottom":
                  appState.zenModeEnabled,
              })}
            />
          )}
          <Stack.Col gap={2}>
            <Section heading="canvasActions">
              {!appState.viewModeOnly && (
                <Tooltip
                  label={
                    appState.viewModeEnabled
                      ? "Edit mode"
                      : t("labels.viewMode")
                  }
                >
                  <div className={clsx("view-mode-button")}>
                    {actionManager.renderAction("viewMode")}
                  </div>
                </Tooltip>
              )}

              <Tooltip label={t("buttons.smartZoom")}>
                <div className={clsx("smart-zoom-button")}>
                  {actionManager.renderAction("smartZoom")}
                </div>
              </Tooltip>

              {(zoomUIEnabled || minimapUIEnabled) &&
                app.isNavigationEnabled() && (
                  <ZoomActions
                    actionManager={actionManager}
                    zoomUIEnabled={zoomUIEnabled}
                    minimapUIEnabled={minimapUIEnabled}
                    zenModeEnabled={appState.zenModeEnabled}
                  />
                )}

              {defaultUIEnabled && !appState.viewModeEnabled && (
                <UndoRedoActions
                  renderAction={actionManager.renderAction}
                  className={clsx("zen-mode-transition", {
                    "layer-ui__wrapper__footer-left--transition-bottom":
                      appState.zenModeEnabled,
                  })}
                />
              )}
            </Section>
          </Stack.Col>
        </div>
      )}
      <FooterCenterTunnel.Out />
      {(defaultUIEnabled || renderWelcomeScreen) && (
        <div
          className={clsx(
            "layer-ui__wrapper__footer-right zen-mode-transition",
            {
              "transition-right": appState.zenModeEnabled,
            },
          )}
        >
          <div style={{ position: "relative" }}>
            {renderWelcomeScreen && <WelcomeScreenHelpHintTunnel.Out />}
            {defaultUIEnabled && (
              <HelpButton
                onClick={() => actionManager.executeAction(actionShortcuts)}
              />
            )}
          </div>
        </div>
      )}
      {defaultUIEnabled && (
        <ExitZenModeButton showExitZenModeBtn={showExitZenModeBtn} />
      )}
    </footer>
  );
};

export default Footer;
Footer.displayName = "Footer";
