import { CLASSES, KEYS, MIN_ZOOM, ZOOM_STEP } from "@excalidraw/common";

import { resolveInputDevice } from "../appState";
import { updatePromptly } from "../reactUtils";
import { getNormalizedZoom } from "../scene";
import { getViewportForZoomWithScrollConstraints } from "../viewport";

import type App from "./App";

/** `MouseEvent.buttons` bit of the wheel (middle) button */
const WHEEL_BUTTON_MASK = 4;

/** MyOC: from this size on, a wheel step is one notch of a mouse. A trackpad
 * sends many small ones. */
const NOTCH_DELTA = 40;
/** ms in which a glide gets about two thirds of the way to its end */
const GLIDE_TIME = 42;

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
  private isOverEditorSurface = (event: WheelEvent): boolean => {
    const { ownerWindow } = this.app;
    return !!(
      event.target instanceof ownerWindow.HTMLCanvasElement ||
      event.target instanceof ownerWindow.HTMLTextAreaElement ||
      event.target instanceof ownerWindow.HTMLIFrameElement ||
      // MyOC: the target can be the icon, which is no HTMLElement
      (event.target instanceof ownerWindow.Element &&
        event.target.closest(".image-buttons")) ||
      (event.target instanceof ownerWindow.HTMLElement &&
        (event.target.classList.contains(CLASSES.FRAME_NAME) ||
          // MyOC: the wheel zooms while the eye dropper is active, too
          event.target.classList.contains("excalidraw-eye-dropper-backdrop")))
    );
  };

  handle = (event: WheelEvent) =>
    updatePromptly(this.app, () => this.handleEvent(event));

  private handleEvent = (event: WheelEvent) => {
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

    this.stopGlide();
    // Shift pans horizontally; ctrl/cmd+shift pans vertically.
    if (event.shiftKey) {
      // on Mac, shift+wheel tends to result in deltaX
      const delta = deltaY || deltaX;
      this.app.viewport.panBy(
        hasZoomModifier ? { x: 0, y: -delta } : { x: -delta, y: 0 },
        { isPanStep: true },
      );
      return;
    }

    this.app.viewport.panBy({ x: -deltaX, y: -deltaY }, { isPanStep: true });
  };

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

  /** MyOC: the zoom that a glide goes to */
  private glide: {
    target: number;
    time: number;
    frame: number;
    /** The zoom before the last step, and after it: React can still have the
     * first one. Any other comes from something else, which ends the glide. */
    zooms: number[];
  } | null = null;

  /** MyOC: with a `SceneBackend`, a notch of a mouse wheel glides to the next
   * zoom and does not jump: each step on the way costs almost nothing there. The
   * first step is in the frame of the event, so nothing starts later. */
  private glideBy(deltaY: number) {
    const { app } = this;
    const { state, ownerWindow } = app;
    const sign = Math.sign(deltaY);
    if (this.glide && !this.glide.zooms.includes(state.zoom.value)) {
      this.stopGlide();
    }
    const from = this.glide?.target ?? state.zoom.value;
    const minZoom = state.scrollConstraints?.lockZoom
      ? state.scrollConstraints.zoom
      : MIN_ZOOM;
    const target = Math.max(
      minZoom,
      getNormalizedZoom(
        from - sign * (ZOOM_STEP + Math.log10(Math.max(1, from))),
      ),
    );
    if (this.glide) {
      this.glide.target = target;
      return;
    }
    const glide = {
      target,
      time: performance.now() - 16,
      frame: 0,
      zooms: [state.zoom.value],
    };
    this.glide = glide;
    const step = () => {
      const now = performance.now();
      const zoom = app.state.zoom.value;
      if (!glide.zooms.includes(zoom)) {
        this.glide = null;
        return;
      }
      const share = 1 - Math.exp(-(now - glide.time) / GLIDE_TIME);
      glide.time = now;
      const rest = glide.target / zoom;
      const isEnd = Math.abs(Math.log(rest)) < 0.004;
      const next = isEnd ? glide.target : zoom * rest ** share;
      glide.zooms = [zoom, getNormalizedZoom(Math.max(next, minZoom))];
      const didMove = this.zoomTo(() => next);
      if (isEnd || !didMove || app.unmounted) {
        this.glide = null;
      } else {
        glide.frame = ownerWindow.requestAnimationFrame(() =>
          updatePromptly(app, step),
        );
      }
    };
    step();
  }

  /** Call it when something else moves the view. */
  stopGlide = () => {
    if (this.glide) {
      this.app.ownerWindow.cancelAnimationFrame(this.glide.frame);
      this.glide = null;
    }
  };

  private canGlide(deltaY: number) {
    return (
      Math.abs(deltaY) >= NOTCH_DELTA &&
      !!this.app.canvasLayers.backend &&
      !this.app.ownerWindow.matchMedia?.("(prefers-reduced-motion: reduce)")
        .matches
    );
  }

  /** Zooms by a wheel delta (positive = zoom out) around the pointer. */
  zoomBy = (deltaY: number) => {
    if (this.canGlide(deltaY)) {
      this.glideBy(deltaY);
      return;
    }
    this.stopGlide();

    const sign = Math.sign(deltaY);
    const MAX_STEP = ZOOM_STEP * 100;
    const absDelta = Math.abs(deltaY);
    let delta = deltaY;
    if (absDelta > MAX_STEP) {
      delta = MAX_STEP * sign;
    }

    this.zoomTo((zoom) => {
      let newZoom = zoom - delta / 100;
      // increase zoom steps the more zoomed-in we are (applies to >100% only)
      newZoom +=
        Math.log10(Math.max(1, zoom)) *
        -sign *
        // reduced amplification for small deltas (small movements on a trackpad)
        Math.min(1, absDelta / 20);
      return newZoom;
    });
  };

  /** Zooms around the pointer. `getZoom` gets the zoom before. */
  private zoomTo = (getZoom: (zoom: number) => number) => {
    const { viewport } = this.app;

    // where the pointer is now — the updater below runs when React flushes,
    // by which time the pointer may have moved on (`lastPosition` is live)
    const pointer = { ...viewport.lastPosition };

    const didTranslate = viewport.translate(
      // computed from the state the zoom applies to, not `app.state`: wheel
      // ticks arriving before React has flushed the previous one would
      // otherwise all start from the same zoom and collapse into one step
      (state) => {
        const newZoom = getZoom(state.zoom.value);

        const minZoom = state.scrollConstraints?.lockZoom
          ? state.scrollConstraints.zoom
          : MIN_ZOOM;
        const nextZoom = getNormalizedZoom(Math.max(newZoom, minZoom));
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
    );
    if (didTranslate) {
      this.app.resetShouldCacheIgnoreZoomDebounced(pointer);
    }
    return didTranslate;
  };
}
