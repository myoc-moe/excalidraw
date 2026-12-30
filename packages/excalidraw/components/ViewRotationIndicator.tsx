import clsx from "clsx";

import type { Radians } from "@excalidraw/math";

import { resolveViewRotationOptions } from "./App.rotate";

import "./ViewRotationIndicator.scss";

import type { AppClassProperties } from "../types";

/** MyOC: an arrow that shows the angle of the view while the view turns */
export const ViewRotationIndicator = ({
  app,
  viewpointRotation,
}: {
  app: AppClassProperties;
  viewpointRotation: Radians;
}) => {
  const { isTurning } = app.rotate.useStatus();
  const { showIndicator, indicatorFadeDuration } = resolveViewRotationOptions(
    app.props.viewRotationOptions,
  );
  if (!showIndicator) {
    return null;
  }
  return (
    <div
      className={clsx("ViewRotationIndicator", {
        "ViewRotationIndicator--visible": isTurning,
      })}
      style={{
        transitionDuration: isTurning ? "0.1s" : `${indicatorFadeDuration}ms`,
      }}
      aria-hidden="true"
      data-testid="view-rotation-indicator"
    >
      <svg
        viewBox="0 0 24 24"
        style={{ transform: `rotate(${viewpointRotation}rad)` }}
      >
        <path d="M12 20V4M5.5 10.5 12 4l6.5 6.5" />
      </svg>
    </div>
  );
};
