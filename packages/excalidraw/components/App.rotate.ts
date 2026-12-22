import { normalizeViewRotation } from "@excalidraw/common";
import { degreesToRadians, radiansToDegrees } from "@excalidraw/math";

import type { Degrees, Radians } from "@excalidraw/math";

// -----------------------------------------------------------------------------
// MyOC: the maths of a view rotation. Angles are clockwise, in degrees, and
// become an `appState.viewpointRotation` in `toViewRotation`.
// -----------------------------------------------------------------------------

/** degrees per px of a drag */
const DRAG_SPEED = 0.5;
/** the steps of the lock (the magnet or Ctrl/Cmd) and of the turn actions */
const LOCK_STEP = 15;
/** how near to a right angle, in degrees, a rotation snaps to it */
const SOFT_SNAP_RANGE = 5;
/** how far, in px, the fingers go around the circle between them before a
 * two-finger gesture also rotates */
const TWIST_THRESHOLD = 25;

/** a drag or a twist that turns the view */
export type ViewTurn = Readonly<{
  /** the angle that the pointer asks for, before any snap */
  degrees: number;
  /** set once the turn was out of the range of the soft snap, so that a small
   * turn away from a right angle is possible */
  softSnaps: boolean;
}>;

export const toViewRotation = (degrees: number): Radians =>
  normalizeViewRotation(degreesToRadians(degrees as Degrees));

const getNearestRightAngle = (degrees: number) => Math.round(degrees / 90) * 90;

const isNearRightAngle = (degrees: number) =>
  Math.abs(degrees - getNearestRightAngle(degrees)) <= SOFT_SNAP_RANGE;

export const startTurn = (viewpointRotation: Radians): ViewTurn => {
  const degrees = radiansToDegrees(viewpointRotation);
  return { degrees, softSnaps: !isNearRightAngle(degrees) };
};

export const continueTurn = (turn: ViewTurn, degrees: number): ViewTurn => {
  const nextDegrees = turn.degrees + degrees;
  return {
    degrees: nextDegrees,
    softSnaps: turn.softSnaps || !isNearRightAngle(nextDegrees),
  };
};

/** the rotation that a turn gives the view */
export const getTurnRotation = (
  { degrees, softSnaps }: ViewTurn,
  isLocked: boolean,
): Radians =>
  toViewRotation(
    isLocked
      ? Math.round(degrees / LOCK_STEP) * LOCK_STEP
      : softSnaps && isNearRightAngle(degrees)
      ? getNearestRightAngle(degrees)
      : degrees,
  );

/** right and up are clockwise */
export const getDragDegrees = (deltaX: number, deltaY: number) =>
  DRAG_SPEED * (deltaX - deltaY);

/** with the magnet on, Ctrl/Cmd turns the lock off, as it does for snapping */
export const isRotationLocked = (isMagnetOn: boolean, isCtrlOrCmd: boolean) =>
  isMagnetOn !== isCtrlOrCmd;

/** how far a twist has to go, for the smallest distance between the fingers */
export const getTwistThresholdDegrees = (distance: number) =>
  (TWIST_THRESHOLD / (Math.PI * distance)) * 360;

/** where the view goes when the fingers of a twist lift, if anywhere */
export const getSettledRotation = (
  viewpointRotation: Radians,
): Radians | null => {
  const degrees = radiansToDegrees(viewpointRotation);
  return isNearRightAngle(degrees)
    ? toViewRotation(getNearestRightAngle(degrees))
    : null;
};

/** the next lock step to the left (-1) or to the right (1) */
export const getNextStepRotation = (
  viewpointRotation: Radians,
  direction: -1 | 1,
): Radians => {
  // without the float noise of radians, which would repeat a step
  const steps =
    Math.round(radiansToDegrees(viewpointRotation) * 100) / 100 / LOCK_STEP;
  return toViewRotation(
    (direction === 1 ? Math.floor(steps) + 1 : Math.ceil(steps) - 1) *
      LOCK_STEP,
  );
};
