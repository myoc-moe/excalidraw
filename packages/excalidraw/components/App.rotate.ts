import {
  DRAGGING_THRESHOLD,
  easeOut,
  Emitter,
  EVENT,
  KEYS,
  normalizeViewRotation,
  POINTER_BUTTON,
} from "@excalidraw/common";
import { degreesToRadians, radiansToDegrees } from "@excalidraw/math";
import { useEffect, useState } from "react";
import { flushSync } from "react-dom";

import type { Degrees, Radians } from "@excalidraw/math";

import { isRotateViewToolActive } from "../appState";
import { withBatchedUpdates, withBatchedUpdatesThrottled } from "../reactUtils";
import { AnimationController } from "../renderer/animation";
import { getPivotAt, getScrollForPivot } from "../viewport";

import { ROTATE_VIEW_DRAG_CURSOR } from "./App.cursor";

import type React from "react";

import type { AppState, PointerCoords } from "../types";
import type { ViewPivot } from "../viewport";
import type App from "./App";

// -----------------------------------------------------------------------------
// MyOC: the maths of a view rotation. Angles are clockwise, in degrees, and
// become an `appState.viewpointRotation` in `toViewRotation`.
// -----------------------------------------------------------------------------

/** the numbers of a view rotation that the host can change
 * (`props.viewRotationOptions`) */
export type ViewRotationOptions = {
  /** degrees per px of a drag, above 0 */
  dragSpeed: number;
  /** the steps, in degrees, of the lock (the magnet or Ctrl/Cmd) and of the turn
   * actions, above 0 and up to 180 */
  lockStep: number;
  /** how near to a right angle, in degrees, a rotation snaps to it, below
   * 45. 0 switches the snap off. */
  snapRange: number;
  /** how far, in px, the fingers go around the circle between them before a
   * two-finger gesture also rotates */
  twistThreshold: number;
  /** whether the arrow shows while the view turns */
  showIndicator: boolean;
  /** how long the arrow takes to fade out, in ms */
  indicatorFadeDuration: number;
};

export const DEFAULT_VIEW_ROTATION_OPTIONS: Readonly<ViewRotationOptions> = {
  dragSpeed: 0.5,
  lockStep: 15,
  snapRange: 5,
  twistThreshold: 25,
  showIndicator: true,
  indicatorFadeDuration: 500,
};

/** the options with the default for each one that is missing or not valid */
export const resolveViewRotationOptions = (
  options: Partial<ViewRotationOptions> | undefined,
): ViewRotationOptions => {
  const defaults = DEFAULT_VIEW_ROTATION_OPTIONS;
  const pick = (
    name: Exclude<keyof ViewRotationOptions, "showIndicator">,
    isValid: (value: number) => boolean,
  ) => {
    const value = options?.[name];
    return value !== undefined && Number.isFinite(value) && isValid(value)
      ? value
      : defaults[name];
  };
  return {
    dragSpeed: pick("dragSpeed", (value) => value > 0),
    lockStep: pick("lockStep", (value) => value > 0 && value <= 180),
    snapRange: pick("snapRange", (value) => value >= 0 && value < 45),
    twistThreshold: pick("twistThreshold", (value) => value >= 0),
    showIndicator: options?.showIndicator ?? defaults.showIndicator,
    indicatorFadeDuration: pick("indicatorFadeDuration", (value) => value >= 0),
  };
};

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

const isNearRightAngle = (degrees: number, snapRange: number) =>
  Math.abs(degrees - getNearestRightAngle(degrees)) <= snapRange;

export const startTurn = (
  viewpointRotation: Radians,
  snapRange: number,
): ViewTurn => {
  const degrees = radiansToDegrees(viewpointRotation);
  return { degrees, softSnaps: !isNearRightAngle(degrees, snapRange) };
};

export const continueTurn = (
  turn: ViewTurn,
  degrees: number,
  snapRange: number,
): ViewTurn => {
  const nextDegrees = turn.degrees + degrees;
  return {
    degrees: nextDegrees,
    softSnaps: turn.softSnaps || !isNearRightAngle(nextDegrees, snapRange),
  };
};

/** the rotation that a turn gives the view */
export const getTurnRotation = (
  { degrees, softSnaps }: ViewTurn,
  isLocked: boolean,
  { lockStep, snapRange }: Pick<ViewRotationOptions, "lockStep" | "snapRange">,
): Radians =>
  toViewRotation(
    isLocked
      ? Math.round(degrees / lockStep) * lockStep
      : softSnaps && isNearRightAngle(degrees, snapRange)
      ? getNearestRightAngle(degrees)
      : degrees,
  );

/** right and up are clockwise */
export const getDragDegrees = (
  deltaX: number,
  deltaY: number,
  dragSpeed: number,
) => dragSpeed * (deltaX - deltaY);

/** with the magnet on, Ctrl/Cmd turns the lock off, as it does for snapping */
export const isRotationLocked = (isMagnetOn: boolean, isCtrlOrCmd: boolean) =>
  isMagnetOn !== isCtrlOrCmd;

/** how far a twist has to go, for the smallest distance between the fingers */
export const getTwistThresholdDegrees = (
  distance: number,
  twistThreshold: number,
) => (twistThreshold / (Math.PI * distance)) * 360;

/** where the view goes when the fingers of a twist lift, if anywhere */
export const getSettledRotation = (
  viewpointRotation: Radians,
  snapRange: number,
): Radians | null => {
  const degrees = radiansToDegrees(viewpointRotation);
  return isNearRightAngle(degrees, snapRange)
    ? toViewRotation(getNearestRightAngle(degrees))
    : null;
};

/** the next step of the lock to the left (-1) or to the right (1) */
export const getNextStepRotation = (
  viewpointRotation: Radians,
  direction: -1 | 1,
  lockStep: number,
): Radians => {
  // without the float noise of radians, which would repeat a step
  const steps =
    Math.round((radiansToDegrees(viewpointRotation) / lockStep) * 1000) / 1000;
  return toViewRotation(
    (direction === 1 ? Math.floor(steps) + 1 : Math.ceil(steps) - 1) * lockStep,
  );
};

/** in ms */
const TURN_ANIMATION_DURATION = 260;
const SETTLE_ANIMATION_DURATION = 140;

export type ViewRotationStatus = Readonly<{
  /** whether a drag, a twist or an animation turns the view now */
  isTurning: boolean;
  /** whether Shift and Space are held, for a drag that turns the view */
  areKeysHeld: boolean;
}>;

/** the line from one finger to the other */
const getFingerLine = ([a, b]: readonly PointerCoords[]) => ({
  degrees: radiansToDegrees(Math.atan2(b.y - a.y, b.x - a.x) as Radians),
  distance: Math.hypot(b.x - a.x, b.y - a.y),
});

/**
 * MyOC: turns the view: a drag with the rotate view tool or with Shift+Space
 * held, the twist of a two-finger gesture, and the animated turns. One drag at
 * a time, which owns its window listeners and teardown, as a drag-pan does (see
 * `AppPan`).
 *
 * It owns every animated angle. A turn about the screen centre changes only
 * `viewpointRotation`, so it runs next to a navigation, which still goes where
 * it fitted the view before the turn, and it does not end the follow mode. A
 * drag and a twist go through `viewport.translate`, and take over from both.
 */
export class AppRotate {
  private status: ViewRotationStatus = { isTurning: false, areKeysHeld: false };
  private readonly onStatusChange = new Emitter<[status: ViewRotationStatus]>();
  private teardown: (() => void) | null = null;
  /** the drag in progress, or the twist once it is past its threshold */
  private turn: ViewTurn | null = null;
  /** whether the last drag went further than a tap does */
  private hasDragMoved = false;
  /** whether the drag before this one was no more than a tap */
  private isDoubleTap = false;
  /** the two-finger gesture in progress, if any */
  private twist: {
    /** the angle between the fingers at their last move */
    lastDegrees: number;
    /** how far they went around each other, before the view turns */
    travelledDegrees: number;
    smallestDistance: number;
    /** the point between the fingers, once they turn the view */
    pivot: ViewPivot | null;
  } | null = null;
  /** the animated turn in progress, if any */
  private animation: {
    from: number;
    distance: number;
    target: Radians;
    /** what stays in place, if not the screen centre */
    pivot?: ViewPivot | null;
    /** whether `setViewport` restores a view, and this is its angle */
    isRestore?: boolean;
  } | null = null;

  /** unique per instance (see `ViewportAnimationKeys`) */
  private readonly animationKey = Symbol("rotateViewAnimation");

  constructor(
    private app: App,
    private dependencies: {
      /** pointers currently down (a two-finger gesture is not a drag) */
      getPointerCount: () => number;
    },
  ) {}

  private get options() {
    return resolveViewRotationOptions(this.app.props.viewRotationOptions);
  }

  /** whether a drag is turning the view */
  isActive = () => this.teardown !== null;

  /** whether a press would start a drag that turns the view */
  isReady = () =>
    this.status.areKeysHeld ||
    (isRotateViewToolActive(this.app.state) && !this.app.pan.isSpaceHeld());

  areKeysHeld = () => this.status.areKeysHeld;

  /** Shift and Space held together turn a main-button drag into a rotation */
  setKeysHeld = (areKeysHeld: boolean) => {
    this.setStatus({ areKeysHeld });
  };

  /* eslint-disable react-hooks/rules-of-hooks -- called from function
     components (see `AppModifiers.useHeld`) */
  /** a hook, for the indicator and the hint. Not in appState, so that a change
   * re-renders only them. */
  useStatus(): ViewRotationStatus {
    const [status, setStatus] = useState(this.status);
    useEffect(() => {
      // catches a change between the render and subscribing
      setStatus(this.status);
      return this.onStatusChange.on((status) => setStatus(status));
    }, []);
    return status;
  }
  /* eslint-enable react-hooks/rules-of-hooks */

  private setStatus = (update: Partial<ViewRotationStatus>) => {
    const status = { ...this.status, ...update };
    if (
      status.isTurning !== this.status.isTurning ||
      status.areKeysHeld !== this.status.areKeysHeld
    ) {
      this.status = status;
      this.onStatusChange.trigger(status);
    }
  };

  /**
   * Whether a two-finger gesture turns the view, or settles its angle. A locked
   * view then keeps its overscroll until the gesture releases it.
   */
  isTwisting = () => (!!this.twist && !!this.turn) || !!this.animation?.pivot;

  /** starts to follow the fingers of a two-finger gesture */
  startTwist = (fingers: readonly PointerCoords[]) => {
    if (!this.app.props.viewRotationEnabled) {
      return;
    }
    const { degrees, distance } = getFingerLine(fingers);
    this.turn = null;
    this.twist = {
      lastDegrees: degrees,
      travelledDegrees: 0,
      smallestDistance: distance,
      pivot: null,
    };
  };

  /**
   * The rotation of the view for a move of the fingers, and the scene point
   * that stays between them. `null` until they twisted far enough, so that a
   * pan or a pinch does not turn the view.
   *
   * `getPivot` takes the state from which the twist starts, and where the centre
   * was in it.
   */
  moveTwist = (
    fingers: readonly PointerCoords[],
    centre: { clientX: number; clientY: number },
    isCtrlOrCmd: boolean,
  ): {
    viewpointRotation: Radians;
    getPivot: (
      state: Readonly<AppState>,
      from: { clientX: number; clientY: number },
    ) => ViewPivot;
  } | null => {
    const { twist } = this;
    if (!twist) {
      return null;
    }
    const { degrees, distance } = getFingerLine(fingers);
    const travelled = radiansToDegrees(
      toViewRotation(degrees - twist.lastDegrees),
    );
    twist.lastDegrees = degrees;
    if (this.app.viewport.isLockedTransitionPending) {
      return null;
    }
    twist.travelledDegrees += travelled;
    twist.smallestDistance = Math.min(twist.smallestDistance, distance);

    if (this.turn) {
      this.turn = continueTurn(this.turn, travelled, this.options.snapRange);
    } else if (
      Math.abs(twist.travelledDegrees) >=
      getTwistThresholdDegrees(
        twist.smallestDistance,
        this.options.twistThreshold,
      )
    ) {
      // from here on, without a jump by the threshold
      this.turn = startTurn(
        this.app.state.viewpointRotation,
        this.options.snapRange,
      );
      this.setStatus({ isTurning: true });
    }
    if (!this.turn) {
      return null;
    }
    return {
      viewpointRotation: this.getRotation(this.turn, isCtrlOrCmd),
      getPivot: (state, from) =>
        (twist.pivot = {
          ...(twist.pivot ?? getPivotAt(from, state)),
          ...centre,
        }),
    };
  };

  /** ends the twist, if any: near a right angle, the view settles there */
  endTwist = () => {
    const { twist, turn } = this;
    if (!twist) {
      return;
    }
    this.twist = null;
    this.turn = null;
    this.setStatus({ isTurning: false });
    const rotation =
      turn &&
      getSettledRotation(
        this.app.state.viewpointRotation,
        this.options.snapRange,
      );
    if (rotation !== null) {
      this.animateTo(rotation, SETTLE_ANIMATION_DURATION, {
        pivot: twist.pivot,
      });
    }
  };

  /** ends the drag, if any */
  end = () => {
    this.teardown?.();
  };

  /** starts a drag for the pointerdown if it qualifies; returns whether it
   * did */
  start = (event: React.PointerEvent<HTMLElement>): boolean => {
    const { app } = this;
    if (
      event.button !== POINTER_BUTTON.MAIN ||
      this.dependencies.getPointerCount() > 1 ||
      !this.isReady() ||
      !app.isInteractionEnabled()
    ) {
      return false;
    }

    // see `AppPan.start` for the focus and the default action
    app.focusContainer();
    if (!app.state.editingTextElement) {
      event.preventDefault();
    }

    app.cursor.set(ROTATE_VIEW_DRAG_CURSOR);

    this.turn = startTurn(app.state.viewpointRotation, this.options.snapRange);
    this.isDoubleTap = !this.hasDragMoved;
    this.hasDragMoved = false;
    const { clientX: startX, clientY: startY } = event;
    let { clientX: lastX, clientY: lastY } = event;
    let isCtrlOrCmd = event[KEYS.CTRL_OR_CMD];

    const onPointerMove = withBatchedUpdatesThrottled(
      (event: PointerEvent) => {
        const degrees = getDragDegrees(
          event.clientX - lastX,
          event.clientY - lastY,
          this.options.dragSpeed,
        );
        lastX = event.clientX;
        lastY = event.clientY;
        isCtrlOrCmd = event[KEYS.CTRL_OR_CMD];
        this.hasDragMoved ||=
          Math.hypot(lastX - startX, lastY - startY) > DRAGGING_THRESHOLD;
        this.applyTurn(degrees, isCtrlOrCmd);
      },
      app.ownerWindow,
      app,
    );
    // the lock follows Ctrl/Cmd also while the pointer rests
    const onKeyChange = withBatchedUpdates((event: KeyboardEvent) => {
      if (event[KEYS.CTRL_OR_CMD] !== isCtrlOrCmd) {
        isCtrlOrCmd = event[KEYS.CTRL_OR_CMD];
        this.applyTurn(0, isCtrlOrCmd);
      }
    });

    const teardown = withBatchedUpdates(
      (upEvent?: PointerEvent | FocusEvent) => {
        app.ownerWindow.removeEventListener(EVENT.POINTER_MOVE, onPointerMove);
        app.ownerWindow.removeEventListener(EVENT.KEYDOWN, onKeyChange);
        app.ownerWindow.removeEventListener(EVENT.KEYUP, onKeyChange);
        app.ownerWindow.removeEventListener(EVENT.POINTER_UP, teardown);
        app.ownerWindow.removeEventListener(EVENT.BLUR, teardown);
        onPointerMove.flush();
        this.teardown = null;
        this.turn = null;
        this.setStatus({ isTurning: false });
        app.cursor.reset();
        // once the last move is in the state
        app.setState({ cursorButton: "up" }, () => {
          // not over the button state of a new press (see `AppPan`)
          if (app.state.cursorButton === "up") {
            const pointer =
              upEvent && "clientX" in upEvent
                ? upEvent
                : { clientX: lastX, clientY: lastY };
            app.savePointer(pointer.clientX, pointer.clientY, "up");
          }
          app.viewport.releaseOverscroll();
        });
      },
    );
    this.teardown = teardown;
    app.ownerWindow.addEventListener(EVENT.POINTER_MOVE, onPointerMove, {
      passive: true,
    });
    app.ownerWindow.addEventListener(EVENT.KEYDOWN, onKeyChange);
    app.ownerWindow.addEventListener(EVENT.KEYUP, onKeyChange);
    app.ownerWindow.addEventListener(EVENT.POINTER_UP, teardown);
    app.ownerWindow.addEventListener(EVENT.BLUR, teardown);
    return true;
  };

  /**
   * A double-click turns the view back to upright. Returns whether the
   * double-click was for the view.
   */
  handleDoubleClick = (type: string): boolean => {
    if (!this.isReady()) {
      return false;
    }
    // a double-tap is told by its presses only, which 2 quick drags have too
    if (type !== "touch" || this.isDoubleTap) {
      this.turnTo(0 as Radians);
    }
    return true;
  };

  /** turns the view to an angle by the shortest way, about the screen centre */
  turnTo = (rotation: Radians) => {
    if (!this.app.props.viewRotationEnabled) {
      return;
    }
    this.stop();
    this.animateTo(rotation, TURN_ANIMATION_DURATION);
  };

  /** turns the view to an angle while `setViewport` goes to its target, by the
   * same pace. The caller stops the other rotations first. */
  turnWith = (rotation: Radians, duration: number) => {
    this.animateTo(rotation, duration, { isRestore: true });
  };

  /** turns the view to the next step of the lock, to the left or to the right */
  turnToNextStep = (direction: -1 | 1) => {
    this.turnUnlessPressed(
      getNextStepRotation(
        this.getPendingRotation() ?? this.app.state.viewpointRotation,
        direction,
        this.options.lockStep,
      ),
    );
  };

  turnToUpright = () => {
    this.turnUnlessPressed(0 as Radians);
  };

  /** what a pointer draws, moves or resizes must not turn */
  private turnUnlessPressed = (rotation: Radians) => {
    if (this.dependencies.getPointerCount() === 0) {
      this.turnTo(rotation);
    }
  };

  /** where the animated turn in progress goes, if any */
  getPendingRotation = (): Radians | null => this.animation?.target ?? null;

  /** ends every rotation, where the view is now */
  stop = () => {
    this.end();
    this.twist = null;
    this.turn = null;
    this.setStatus({ isTurning: false });
    this.stopAnimation();
  };

  isMotionReduced = () =>
    this.app.ownerWindow.matchMedia("(prefers-reduced-motion: reduce)").matches;

  private animateTo = (
    rotation: Radians,
    duration: number,
    {
      pivot = null,
      isRestore = false,
    }: { pivot?: ViewPivot | null; isRestore?: boolean } = {},
  ) => {
    this.stopAnimation();

    const from = this.app.state.viewpointRotation;
    const distance = normalizeViewRotation((rotation - from) as Radians);
    if (
      !distance ||
      // no scroll to keep the pivot in place then
      (pivot && this.app.viewport.isLockedTransitionPending)
    ) {
      return;
    }
    const animation = { from, distance, target: rotation, pivot, isRestore };
    this.animation = animation;
    this.setStatus({ isTurning: !isRestore });
    const isMotionReduced = this.isMotionReduced();
    AnimationController.start<{ elapsed: number }>(
      this.animationKey,
      ({ deltaTime, state }) => {
        const elapsed = (state?.elapsed ?? 0) + deltaTime;
        if (elapsed >= duration) {
          this.showAnimationFrame(animation.target);
          // once the angle is in the state, for `isTwisting`
          this.app.setState(null, () => {
            if (this.animation === animation) {
              this.stopAnimation();
            }
          });
          return null;
        }
        this.showAnimationFrame(
          normalizeViewRotation(
            (animation.from +
              animation.distance *
                (isMotionReduced ? 1 : easeOut(elapsed / duration))) as Radians,
          ),
        );
        return { elapsed };
      },
      this.app.ownerWindow,
    );
  };

  private showAnimationFrame = (viewpointRotation: Radians) => {
    const pivot = this.animation?.pivot;
    if (pivot) {
      this.setRotation(viewpointRotation, pivot);
    } else {
      this.app.setState({ viewpointRotation });
    }
  };

  /** a navigation that starts now has the scroll and the zoom: an animated turn
   * goes on about the screen centre */
  detachAnimation = () => {
    if (this.animation) {
      this.animation.pivot = null;
      this.animation.isRestore = false;
    }
  };

  /** puts the view at the end of an animated turn, and of the restore that it
   * belongs to, so that what a new press starts is not turned */
  finishAnimation = () => {
    const { animation } = this;
    if (animation) {
      flushSync(() => {
        this.showAnimationFrame(animation.target);
        if (animation.isRestore) {
          this.app.viewport.finishTransition();
        }
      });
      this.stopAnimation();
    }
  };

  /** a flip of the view mirrors its angle, so a turn in progress goes on from
   * the mirrored angle */
  onViewFlip = () => {
    if (this.turn) {
      this.turn = { ...this.turn, degrees: -this.turn.degrees };
    }
    if (this.animation) {
      this.animation.from *= -1;
      this.animation.distance *= -1;
      this.animation.target = normalizeViewRotation(
        -this.animation.target as Radians,
      );
    }
  };

  destroy = () => {
    this.end();
    this.stopAnimation();
  };

  /** returns whether the view turns: not while it goes to a locked viewport */
  private setRotation = (
    viewpointRotation: Radians,
    pivot?: ViewPivot | null,
  ) =>
    this.app.viewport.translate((state) => ({
      viewpointRotation,
      ...(pivot
        ? getScrollForPivot(pivot, { ...state, viewpointRotation })
        : { scrollX: state.scrollX, scrollY: state.scrollY }),
    }));

  private getRotation = (turn: ViewTurn, isCtrlOrCmd: boolean) =>
    getTurnRotation(
      turn,
      isRotationLocked(this.app.state.objectsSnapModeEnabled, isCtrlOrCmd),
      this.options,
    );

  private applyTurn = (degrees: number, isCtrlOrCmd: boolean) => {
    if (!this.turn) {
      return;
    }
    const turn = continueTurn(this.turn, degrees, this.options.snapRange);
    if (this.setRotation(this.getRotation(turn, isCtrlOrCmd))) {
      this.turn = turn;
      this.setStatus({ isTurning: true });
    }
  };

  private stopAnimation = () => {
    if (this.animation) {
      this.animation = null;
      this.setStatus({ isTurning: false });
      AnimationController.cancel(this.animationKey);
    }
  };
}
