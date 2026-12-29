import { CLASSES, KEYS, MIN_ZOOM, ZOOM_STEP } from "@excalidraw/common";

import { resolveInputDevice } from "../appState";
import { withBatchedUpdates } from "../reactUtils";
import { getNormalizedZoom } from "../scene";
import { getViewportForZoomWithScrollConstraints } from "../viewport";

import type App from "./App";
import type { AppState } from "../types";

/** `MouseEvent.buttons` bit of the wheel (middle) button */
const WHEEL_BUTTON_MASK = 4;

/** px of one notch: Chrome gives 100 to 120, a trackpad mostly less than 50 */
const MIN_NOTCH = 50;
/** ms in which the zoom comes closer to its target by two thirds */
const GLIDE_TIME = 45;
/** the zoom is there when this is left, as a logarithm */
const GLIDE_END = 0.002;

const getNextZoom = (state: AppState, zoom: number, deltaY: number) => {
  const sign = Math.sign(deltaY);
  const maxStep = ZOOM_STEP * 100;
  const absDelta = Math.abs(deltaY);
  const delta = Math.min(absDelta, maxStep) * sign;
  let newZoom = zoom - delta / 100;
  // increase zoom steps the more zoomed-in we are (applies to >100% only)
  newZoom +=
    Math.log10(Math.max(1, zoom)) *
    -sign *
    // reduced amplification for small deltas (small movements on a trackpad)
    Math.min(1, absDelta / 20);

  const minZoom = state.scrollConstraints?.lockZoom
    ? state.scrollConstraints.zoom
    : MIN_ZOOM;
  return getNormalizedZoom(Math.max(newZoom, minZoom));
};

/**
 * Wheel input over the editor: pans the canvas, or zooms it around the
 * pointer (`viewport.lastPosition`) — on ctrl/cmd+wheel (which is also how
 * a trackpad pinch is delivered), while the wheel button itself is held
 * down, or on a plain wheel when the input device is a mouse
 * (`appState.inputDevice`). Shift+wheel pans horizontally;
 * ctrl/cmd+shift+wheel pans vertically.
 */
export class AppWheel {
  constructor(private app: App) {}

  /** the editor surfaces whose wheel input the editor consumes; everywhere
   * else (menus, sidebars, …) the DOM keeps scrolling. The frame-name labels
   * are DOM, but sit inside the container this listener is attached to */
  private isOverEditorSurface = (event: WheelEvent) => {
    const { ownerWindow } = this.app;
    return (
      event.target instanceof ownerWindow.HTMLCanvasElement ||
      event.target instanceof ownerWindow.HTMLTextAreaElement ||
      event.target instanceof ownerWindow.HTMLIFrameElement ||
      (event.target instanceof ownerWindow.HTMLElement &&
        (event.target.classList.contains(CLASSES.FRAME_NAME) ||
          // MyOC: the wheel zooms while the eye dropper is active, too
          event.target.classList.contains("excalidraw-eye-dropper-backdrop")))
    );
  };

  handle = withBatchedUpdates((event: WheelEvent) => {
    // NOTE no preventDefault so the page can scroll over the editor
    if (!this.app.isNavigationEnabled()) {
      return;
    }
    if (!this.isOverEditorSurface(event)) {
      // prevent zooming the browser (but allow scrolling DOM)
      if (event[KEYS.CTRL_OR_CMD]) {
        event.preventDefault();
      }

      return;
    }

    event.preventDefault();

    // scrolling with the wheel button held down zooms: the wheel sits under
    // the same finger, so a wheel-button pan can be zoomed without reaching
    // for a modifier — hence it wins over any modifier, and over the
    // drag-pan the button itself started
    const isWheelButtonHeld = !!(event.buttons & WHEEL_BUTTON_MASK);

    // MyOC: Ctrl/Cmd, which locks the angle of a view rotation, would zoom
    if (this.app.rotate.isActive()) {
      return;
    }

    // a drag-pan (wheel button, space+drag, hand tool) in progress owns the
    // viewport; wheel input is ignored meanwhile — except for the wheel
    // button's own zoom
    if (this.app.pan.isActive()) {
      if (!isWheelButtonHeld) {
        return;
      }
      // the drag-pan applies pointer movement once per frame; a move still
      // waiting for its frame has to land before the zoom, or it lands after
      // it — at the new zoom, on a viewport the zoom anchored without it —
      // and the point grabbed by the pan drifts from under the cursor a
      // little on every tick
      this.app.pan.flushMove();
    }

    const { deltaX, deltaY } = event;
    if (!deltaX && !deltaY) {
      return;
    }
    // note that event.ctrlKey is necessary to handle pinch zooming
    const hasZoomModifier = event.metaKey || event.ctrlKey;
    const shouldZoom =
      // a horizontal-only wheel (tilt wheel, sideways two-finger scroll)
      // has nothing to zoom by; it follows the pan mappings below instead
      deltaY !== 0 &&
      (isWheelButtonHeld ||
        (!event.shiftKey &&
          (hasZoomModifier ||
            resolveInputDevice(
              this.app.state.inputDevice,
              this.app.state.wheelZoomsOnDefault,
            ) === "mouse")));
    if (shouldZoom) {
      this.zoomBy(deltaY);
      return;
    }

    // Shift pans horizontally; ctrl/cmd+shift pans vertically.
    if (event.shiftKey) {
      // on Mac, shift+wheel tends to result in deltaX
      const delta = deltaY || deltaX;
      this.app.runGestureStep(() =>
        this.app.viewport.panBy(
          hasZoomModifier ? { x: 0, y: -delta } : { x: -delta, y: 0 },
          { isPanStep: true },
        ),
      );
      return;
    }

    this.app.runGestureStep(() =>
      this.app.viewport.panBy({ x: -deltaX, y: -deltaY }, { isPanStep: true }),
    );
  });

  /**
   * Prevents the browser's own zoom over the non-interactive editor while
   * letting regular scroll through (trackpad pinch is delivered as
   * ctrl+wheel).
   */
  preventBrowserZoom = (event: WheelEvent) => {
    if (event[KEYS.CTRL_OR_CMD]) {
      event.preventDefault();
    }
  };

  /** Zooms by a wheel delta (positive = zoom out) around the pointer. */
  zoomBy = (deltaY: number) => {
    const { viewport } = this.app;
    // where the pointer is now — the updater below runs when React flushes,
    // by which time the pointer may have moved on (`lastPosition` is live)
    const pointer = { ...viewport.lastPosition };

    if (this.glide || this.canGlide(deltaY)) {
      this.glideBy(deltaY, pointer);
      return;
    }

    this.zoomTo(
      (state) => getNextZoom(state, state.zoom.value, deltaY),
      pointer,
    );
  };

  /** SPIKE: a renderer that draws each step of a zoom at full speed can show the
   * steps of a mouse wheel as one move. */
  private glide: {
    /** where the zoom goes to */
    target: AppState["zoom"]["value"];
    /** what the last step has set: something else can set another zoom */
    zoom: AppState["zoom"]["value"];
    pointer: { x: number; y: number };
    time: number;
    frame: number;
  } | null = null;

  /** Only for the wheel of a mouse: a trackpad sends many small steps. */
  private canGlide(deltaY: number) {
    return (
      !!this.app.canvasLayers.backend &&
      Math.abs(deltaY) >= MIN_NOTCH &&
      !this.app.ownerWindow.matchMedia?.("(prefers-reduced-motion: reduce)")
        .matches
    );
  }

  private glideBy(deltaY: number, pointer: { x: number; y: number }) {
    const { state, ownerWindow } = this.app;
    const { glide } = this;
    const isRunning = !!glide && glide.zoom === state.zoom.value;
    if (glide) {
      ownerWindow.cancelAnimationFrame(glide.frame);
    }
    const from = isRunning ? glide.target : state.zoom.value;
    const target = getNextZoom(state, from, deltaY);
    if (target === state.zoom.value && !isRunning) {
      this.glide = null;
      return;
    }
    this.glide = {
      target,
      zoom: state.zoom.value,
      pointer,
      // the first step is part of the frame of the event
      time: isRunning ? glide.time : performance.now() - 1000 / 60,
      frame: 0,
    };
    if (isRunning) {
      this.glide.frame = ownerWindow.requestAnimationFrame(this.glideStep);
    } else {
      this.glideStep();
    }
  }

  private glideStep = () => {
    const { glide } = this;
    const { state, ownerWindow } = this.app;
    if (
      !glide ||
      this.app.unmounted ||
      // something else has moved the view
      glide.zoom !== state.zoom.value
    ) {
      this.glide = null;
      return;
    }
    const now = performance.now();
    const share = 1 - Math.exp(-(now - glide.time) / GLIDE_TIME);
    glide.time = now;
    const ratio = glide.target / glide.zoom;
    const isLast = Math.abs(Math.log(ratio)) < GLIDE_END;
    const next = isLast
      ? glide.target
      : getNormalizedZoom(glide.zoom * ratio ** share);
    const didTranslate = this.zoomTo(() => next, glide.pointer);
    if (isLast || !didTranslate) {
      this.glide = null;
      return;
    }
    glide.zoom = next;
    glide.frame = ownerWindow.requestAnimationFrame(this.glideStep);
  };

  stop() {
    if (this.glide) {
      this.app.ownerWindow.cancelAnimationFrame(this.glide.frame);
      this.glide = null;
    }
  }

  private zoomTo(
    getZoom: (state: AppState) => AppState["zoom"]["value"],
    pointer: { x: number; y: number },
  ) {
    const didTranslate = this.app.runGestureStep(() =>
      this.app.viewport.translate(
        // computed from the state the zoom applies to, not `app.state`: wheel
        // ticks arriving before React has flushed the previous one would
        // otherwise all start from the same zoom and collapse into one step
        (state) => {
          const nextZoom = getZoom(state);
          if (nextZoom === state.zoom.value) {
            // at a zoom limit there is nothing to do; flipping the bitmap-cache
            // flag would only redraw the scene on every tick
            return null;
          }

          const { x: viewportX, y: viewportY } = pointer;

          return {
            ...getViewportForZoomWithScrollConstraints(
              { viewportX, viewportY, nextZoom },
              state,
            ),
            shouldCacheIgnoreZoom: true,
          };
        },
        {
          zoomPreConstrained: true,
          preserveScrollConstraintsSnapBack: true,
        },
      ),
    );
    if (didTranslate) {
      this.app.resetShouldCacheIgnoreZoomDebounced(pointer);
    }
    return didTranslate;
  }
}
