import {
  debounce,
  easeOut,
  isBounds,
  normalizeViewRotation,
  type Bounds,
  type StylesPanelMode,
  viewportVectorToSceneVector,
} from "@excalidraw/common";
import { clamp } from "@excalidraw/math";
import { flushSync } from "react-dom";

import {
  getCommonBounds,
  getCommonBoundsInView,
  isBoundsInView,
  getElementsInGroup,
  isElementLink,
  isExcalidrawElement,
  parseElementLinkFromURL,
} from "@excalidraw/element";

import type { Radians } from "@excalidraw/math";
import type { Merge } from "@excalidraw/common/utility-types";
import type { BoundsInView } from "@excalidraw/element";

import type {
  ExcalidrawElement,
  NonDeleted,
  NonDeletedSceneElementsMap,
} from "@excalidraw/element/types";

import { getLanguage, t } from "../i18n";
import {
  AnimationController,
  type AnimationKey,
  type AnimationScheduler,
} from "../renderer/animation";
import {
  constrainScrollState,
  DEFAULT_OVERSCROLL,
  type SetViewportOptions,
  type SetViewportRect,
  zoomToFitBounds,
} from "../viewport";

import type {
  AppProps,
  AppState,
  NormalizedZoomValue,
  Offsets,
  ScrollConstraints,
  ViewportOffsets,
  ViewportOffsetsOptions,
  ViewportUIDock,
  ViewportUIName,
} from "../types";
import type App from "./App";

/** The AnimationController keys a viewport uses, unique per AppViewport so
 * concurrent editors in the same window never share (or cancel) each
 * other's animations. */
export type ViewportAnimationKeys = {
  scrollToContent: AnimationKey;
  snapBack: AnimationKey;
};

const DEFAULT_SCROLL_ANIMATION_DURATION = 500;

/** rubberband snap-back animation duration, in ms — kept snappier than the
 * default scroll animation so releasing an overscroll feels responsive */
const SNAP_BACK_ANIMATION_DURATION = 250;

/** how long after the last pan/zoom we animate the rubberband back into the
 * scroll constraints box */
const SCROLL_CONSTRAINTS_SNAP_BACK_DELAY = 200;

/** single source of truth for the `--right-sidebar-width` CSS variable */
export const RIGHT_SIDEBAR_WIDTH = 302;

/**
 * Approximate styles panel footprints (panel width + editor edge inset),
 * used by `getOffsets` to reserve space for the panel before it was ever
 * rendered (= measured). Keep roughly in sync with the CSS
 * (`.App-menu__left` width / `.compact-shape-actions-island` min-width +
 * `--editor-container-padding`).
 */
const STYLES_PANEL_APPROX_WIDTH = { full: 216, compact: 64 };

type Viewport = Pick<AppState, "scrollX" | "scrollY" | "zoom">;

/** MyOC: the rotation and the flip of a viewport that changes them */
type Orientation = Pick<AppState, "viewpointFlip" | "viewpointRotation">;

const isSetViewportRect = (target: unknown): target is SetViewportRect => {
  if (!target || typeof target !== "object" || Array.isArray(target)) {
    return false;
  }

  const rect = target as Partial<SetViewportRect>;
  return (
    typeof rect.x === "number" &&
    typeof rect.y === "number" &&
    (rect.width == null || typeof rect.width === "number") &&
    (rect.height == null || typeof rect.height === "number")
  );
};

const getElementsFromId = (
  id: string,
  elementsMap: NonDeletedSceneElementsMap,
) => {
  const element = elementsMap.get(id);
  if (element) {
    return [element];
  }

  return getElementsInGroup(elementsMap, id);
};

type ResolvedViewportTarget = {
  /** null when the target couldn't be resolved (unknown id/link, or all
   * supplied elements deleted) */
  bounds: Bounds | null;
  /** MyOC: what a fit has to show, if not the bounds: in a turned view, the box
   * around the target elements on screen */
  fitBounds?: Bounds | BoundsInView;
  /** how the target was specified, so callers can react to unresolved
   * targets themselves (e.g. toast on a broken element link) */
  type: "element" | "area" | "link";
};

type ResolvableTarget = SetViewportOptions["target"] | BoundsInView;

/** Resolves a `setViewport` target to a scene-coordinate box. */
const resolveViewportTarget = (
  target: ResolvableTarget,
  elementsMap: NonDeletedSceneElementsMap,
  appState: Pick<
    AppState,
    "width" | "height" | "viewpointFlip" | "viewpointRotation"
  >,
): ResolvedViewportTarget => {
  if (typeof target === "string") {
    const isLink = isElementLink(target);
    const type = isLink ? ("link" as const) : ("element" as const);
    const id = isLink ? parseElementLinkFromURL(target) : target;
    const resolved = id ? getElementsFromId(id, elementsMap) : [];

    if (!resolved.length) {
      return { bounds: null, type };
    }

    return {
      bounds: getCommonBounds(resolved, elementsMap),
      fitBounds: getCommonBoundsInView(resolved, elementsMap, appState),
      type,
    };
  }

  if (isBoundsInView(target)) {
    const { center, width, height } = target;
    return {
      bounds: [
        center.x - width / 2,
        center.y - height / 2,
        center.x + width / 2,
        center.y + height / 2,
      ],
      fitBounds: target,
      type: "area",
    };
  }

  if (isBounds(target)) {
    return { bounds: target, type: "area" };
  }

  if (isSetViewportRect(target) && !isExcalidrawElement(target)) {
    const width = target.width ?? appState.width;
    const height = target.height ?? appState.height;
    return {
      bounds: [target.x, target.y, target.x + width, target.y + height],
      type: "area",
    };
  }

  // widening to null values in case the host app doesn't have
  // noUncheckedIndexedAccess enabled
  const targetElements: (ExcalidrawElement | undefined | null)[] =
    Array.isArray(target) ? target : [target];
  const elements = targetElements.reduce<NonDeleted<ExcalidrawElement>[]>(
    (acc, element) => {
      if (element && !element.isDeleted) {
        const sceneElement = elementsMap.get(element.id);
        if (sceneElement) {
          acc.push(sceneElement);
        }
      }
      return acc;
    },
    [],
  );

  const hasNoElements = !elements.length;
  if (elements.length !== targetElements.length || hasNoElements) {
    console.warn(
      "supplied element target(s) for setViewport contain deleted or non-existent elements which have been filtered out",
    );
  }

  if (hasNoElements) {
    return { bounds: null, type: "element" };
  }

  return {
    bounds: getCommonBounds(elements, elementsMap),
    fitBounds: getCommonBoundsInView(elements, elementsMap, appState),
    type: "element",
  };
};

const resolveOverscroll = (
  overscroll: boolean | number | undefined,
): number => {
  if (overscroll === false) {
    return 0;
  }
  if (overscroll === true || overscroll == null) {
    return DEFAULT_OVERSCROLL;
  }
  return Math.max(overscroll, 0);
};

/** Computes the viewport (scroll + zoom) that brings the target box into view,
 * based on the requested fit behavior. */
const getTargetViewport = (
  state: AppState,
  bounds: Bounds | BoundsInView,
  fit: SetViewportOptions["fit"] = "scale-down",
  offsets?: Offsets,
  viewportZoomFactor?: SetViewportOptions["viewportZoomFactor"],
): Viewport => {
  const { appState } = zoomToFitBounds({
    bounds,
    appState: state,
    fit,
    canvasOffsets: offsets,
    steppedZoom: false,
    viewportZoomFactor,
  });

  return {
    scrollX: appState.scrollX,
    scrollY: appState.scrollY,
    zoom: appState.zoom,
  };
};

/** Computes the viewport patch for landing on `bounds`: the target
 * scroll/zoom, plus the scroll lock to install — or `scrollConstraints: null`
 * to clear a previous lock when none is requested. */
const getConstrainedTargetViewport = (
  appState: AppState,
  bounds: Bounds,
  // NOTE offsets must be resolved (see `AppViewport.resolveOffsets`)
  {
    fit,
    offsets,
    lock,
    viewportZoomFactor,
    fitBounds = bounds,
  }: Pick<SetViewportOptions, "fit" | "lock" | "viewportZoomFactor"> & {
    offsets?: Offsets;
    fitBounds?: Bounds | BoundsInView;
  },
): Viewport & { scrollConstraints: ScrollConstraints | null } => {
  const viewport = getTargetViewport(
    appState,
    fitBounds,
    fit,
    offsets,
    viewportZoomFactor,
  );

  if (!lock?.scroll && !lock?.zoom) {
    return { ...viewport, scrollConstraints: null };
  }

  const [x1, y1, x2, y2] = bounds;
  const scrollConstraints: ScrollConstraints = {
    x: x1,
    y: y1,
    width: x2 - x1,
    height: y2 - y1,
    lockScroll: !!lock.scroll,
    lockZoom: !!lock.zoom,
    zoom: viewport.zoom.value,
    overscroll: resolveOverscroll(lock.overscroll),
    offsets,
  };

  return {
    ...constrainScrollState({ ...appState, ...viewport, scrollConstraints }),
    scrollConstraints,
  };
};

/**
 * Computes the viewport patch for `setViewport` options, or `null` for its
 * bounds when the target couldn't be resolved.
 *
 * MyOC: with the `viewpoint` option the target is the box of the upright view,
 * so it needs the same room on screen at any angle.
 */
const resolveTargetViewport = (
  opts: Merge<SetViewportOptions, { target: ResolvableTarget }>,
  elementsMap: NonDeletedSceneElementsMap,
  currentAppState: AppState,
  offsets: Offsets | undefined,
  isRotationEnabled: boolean,
) => {
  const orientation: Orientation | null = opts.viewpoint
    ? {
        viewpointRotation: normalizeViewRotation(
          (isRotationEnabled ? opts.viewpoint.rotation : 0) as Radians,
        ),
        viewpointFlip: opts.viewpoint.flip,
      }
    : null;
  const appState = { ...currentAppState, ...orientation };
  const { bounds, fitBounds, type } = resolveViewportTarget(
    opts.target,
    elementsMap,
    appState,
  );
  if (!bounds) {
    return { viewport: null, type };
  }
  const [x1, y1, x2, y2] = bounds;
  return {
    viewport: {
      ...getConstrainedTargetViewport(appState, bounds, {
        ...opts,
        offsets,
        fitBounds: opts.viewpoint
          ? {
              center: { x: (x1 + x2) / 2, y: (y1 + y2) / 2 },
              width: x2 - x1,
              height: y2 - y1,
            }
          : fitBounds,
      }),
      ...orientation,
    },
    type,
  };
};

/**
 * Interpolates the viewport from `from` to `target` at the (already-eased)
 * blend amount `factor` (0 = `from`, 1 = `target`).
 *
 * Zoom is interpolated geometrically (so it feels uniform), but the pan can't
 * simply lerp alongside it: pairing a geometric zoom with a linear scroll (or
 * a linearly-tweened focal point) makes scene points swoop along curved,
 * non-monotone screen paths once the zoom ratio exceeds ~e (the destination
 * visibly drifts away before converging). Instead we interpolate the view
 * transform affinely — a scene point maps to screen as
 * `(scenePt + scroll) * zoom`, and requiring every point to travel a straight
 * screen line forces `zoom` to be a convex blend `(1-m)*z0 + m*z1` with
 * `scroll * zoom` lerped by that same weight. Deriving `m` from the geometric
 * zoom keeps its pacing while making all screen trajectories straight and
 * monotone.
 */
const interpolateViewport = ({
  from,
  target,
  factor,
}: {
  from: Viewport;
  target: Viewport;
  factor: number;
}): Viewport => {
  if (factor >= 1) {
    // land bit-exactly on the target (`z0 * (z1/z0)^1` can be off by an ulp)
    return { ...target };
  }

  const zoom = (from.zoom.value *
    Math.pow(
      target.zoom.value / from.zoom.value,
      factor,
    )) as NormalizedZoomValue;

  // pan blend weight derived from the zoom blend (0/0 for pure pans, hence
  // the `factor` fallback; near-equal zooms are fine — the ratio limits to
  // `factor` smoothly)
  const m =
    target.zoom.value === from.zoom.value
      ? factor
      : (zoom - from.zoom.value) / (target.zoom.value - from.zoom.value);

  return {
    scrollX:
      ((1 - m) * from.scrollX * from.zoom.value +
        m * target.scrollX * target.zoom.value) /
      zoom,
    scrollY:
      ((1 - m) * from.scrollY * from.zoom.value +
        m * target.scrollY * target.zoom.value) /
      zoom,
    zoom: { value: zoom },
  };
};

type AppViewportDependencies = {
  getContainer: () => HTMLDivElement | null;
  getStylesPanelMode: () => StylesPanelMode;
  isGestureActive: () => boolean;
};

const resolveAnimationDuration = (
  animation: SetViewportOptions["animation"],
): number | null => {
  if (animation === false) {
    return null;
  }
  if (animation === true || animation == null) {
    return DEFAULT_SCROLL_ANIMATION_DURATION;
  }
  return animation.duration ?? DEFAULT_SCROLL_ANIMATION_DURATION;
};

/** MyOC: turns by the shortest way */
const interpolateRotation = (from: Radians, target: Radians, factor: number) =>
  normalizeViewRotation(
    (from +
      normalizeViewRotation((target - from) as Radians) * factor) as Radians,
  );

/** Eases the viewport from its current position to `target` over `duration`,
 * driving the transition through the shared AnimationController so it doesn't
 * slow down other processes. */
const animateToViewport = (
  from: Viewport,
  target: Viewport,
  duration: number,
  key: AnimationKey,
  scheduler: AnimationScheduler,
  onFrame: (
    state: Pick<
      AppState,
      "scrollX" | "scrollY" | "zoom" | "shouldCacheIgnoreZoom"
    >,
    factor: number,
  ) => void,
  onComplete: () => void,
) => {
  AnimationController.start<{ elapsed: number }>(
    key,
    ({ deltaTime, state }) => {
      const elapsed = (state?.elapsed ?? 0) + deltaTime;
      const progress = Math.min(elapsed / duration, 1);
      const factor = easeOut(clamp(progress, 0, 1));

      if (progress < 1) {
        onFrame(
          {
            ...interpolateViewport({ from, target, factor }),
            shouldCacheIgnoreZoom: true,
          },
          factor,
        );
        return { elapsed };
      }

      onComplete();

      return null;
    },
    scheduler,
  );
};

/**
 * Rubberband snap-back: animates the viewport from its current (possibly
 * overscrolled) position back inside the lock box via the shared
 * AnimationController. No-op when already within the hard bounds (or when
 * there is no lock).
 */
export const snapBackToConstraints = (
  state: Pick<
    AppState,
    | "scrollX"
    | "scrollY"
    | "zoom"
    | "width"
    | "height"
    | "viewpointFlip"
    | "viewpointRotation"
    | "scrollConstraints"
  >,
  onFrame: (
    updater: (
      state: Pick<
        AppState,
        | "scrollX"
        | "scrollY"
        | "zoom"
        | "width"
        | "height"
        | "viewpointFlip"
        | "viewpointRotation"
        | "scrollConstraints"
      >,
    ) => Viewport | null,
  ) => void,
  keys: ViewportAnimationKeys,
  scheduler: AnimationScheduler = window,
  duration = SNAP_BACK_ANIMATION_DURATION,
) => {
  const target = constrainScrollState(state);

  if (
    target.scrollX === state.scrollX &&
    target.scrollY === state.scrollY &&
    target.zoom.value === state.zoom.value
  ) {
    return;
  }

  // A programmatic navigation owns the viewport until it settles. A stale
  // rubberband debounce must not supersede it.
  if (AnimationController.running(keys.scrollToContent)) {
    return;
  }

  // Keep the displacement zoom-independent. Each animation frame resolves
  // the resting viewport from the latest state, allowing zoom to update the
  // underlying viewport while the same on-screen rubberband distance decays.
  const overscrollX = (state.scrollX - target.scrollX) * state.zoom.value;
  const overscrollY = (state.scrollY - target.scrollY) * state.zoom.value;

  AnimationController.start<{ elapsed: number }>(
    keys.snapBack,
    ({ deltaTime, state: animationState }) => {
      const elapsed = (animationState?.elapsed ?? 0) + deltaTime;
      const progress = Math.min(elapsed / duration, 1);
      const remaining = 1 - easeOut(clamp(progress, 0, 1));

      onFrame((currentState) => {
        if (!currentState.scrollConstraints) {
          return null;
        }

        const restingViewport = constrainScrollState(currentState);
        const zoom = restingViewport.zoom.value;
        return {
          scrollX: restingViewport.scrollX + (overscrollX * remaining) / zoom,
          scrollY: restingViewport.scrollY + (overscrollY * remaining) / zoom,
          zoom: restingViewport.zoom,
        };
      });

      return progress < 1 ? { elapsed } : null;
    },
    scheduler,
  );
};

/**
 * Owns viewport state transitions and App-bound viewport concerns. Pure
 * viewport geometry remains in `viewport.ts` so actions and public helpers can
 * calculate state without an App instance.
 */
export class AppViewport {
  public lastPosition = { x: 0, y: 0 };

  private activeTransition: {
    target: Viewport &
      Pick<AppState, "scrollConstraints"> &
      Partial<Pick<AppState, "viewpointRotation">>;
    /** MyOC: where the view turns from, if it turns */
    fromRotation: Radians;
  } | null = null;

  private uiLastMeasured = new Map<
    ViewportUIName,
    { side: "left" | "right" | "top" | "bottom"; offset: number }
  >();

  /** Unique per instance (see `ViewportAnimationKeys`); exposed for tests
   * observing the animations. */
  readonly scrollToContentAnimationKey = Symbol("scrollToContentAnimation");
  readonly snapBackAnimationKey = Symbol("snapBackAnimation");

  constructor(
    private app: App,
    private dependencies: AppViewportDependencies,
  ) {}

  get isAnimating() {
    return (
      AnimationController.running(this.scrollToContentAnimationKey) ||
      AnimationController.running(this.snapBackAnimationKey)
    );
  }

  /** Whether a programmatic transition into a locked viewport currently owns
   * user pan/zoom input. */
  get isLockedTransitionPending() {
    return !!this.activeTransition?.target.scrollConstraints;
  }

  invalidateUIOffset = (name: ViewportUIName) => {
    this.uiLastMeasured.delete(name);
  };

  /**
   * The side a rendered side UI (`data-viewport-ui="side"`) docks to, and
   * how far it reaches into the canvas from it, in screen px.
   */
  private measureSide = (node: HTMLElement, containerRect: DOMRect) => {
    const domRect = node.getBoundingClientRect();
    const left = domRect.left - containerRect.left;
    const right = domRect.right - containerRect.left;
    return left + domRect.width / 2 < this.app.state.width / 2
      ? { side: "left" as const, offset: right }
      : { side: "right" as const, offset: this.app.state.width - left };
  };

  /**
   * The side a named surface docks to while it's hidden, and how far it
   * reaches into the canvas from it: as last measured, else approximately.
   */
  private getReservedSide = (
    name: keyof NonNullable<ViewportOffsetsOptions["reserve"]>,
  ) => {
    const isRTL = getLanguage().rtl;
    return (
      this.uiLastMeasured.get(name) ??
      (name === "stylesPanel"
        ? {
            side: isRTL ? ("right" as const) : ("left" as const),
            offset:
              this.dependencies.getStylesPanelMode() === "compact"
                ? STYLES_PANEL_APPROX_WIDTH.compact
                : STYLES_PANEL_APPROX_WIDTH.full,
          }
        : {
            side: isRTL ? ("left" as const) : ("right" as const),
            offset: RIGHT_SIDEBAR_WIDTH,
          })
    );
  };

  private querySideUI = (container: HTMLElement, name: ViewportUIName) =>
    container.querySelector<HTMLElement>(
      `[data-viewport-ui="side"][data-viewport-ui-name="${name}"]`,
    );

  /**
   * Where a rendered side UI is, relative to the editor's container, in
   * screen px; null when it isn't rendered.
   */
  getSideUIRect = (name: ViewportUIName) => {
    const container = this.dependencies.getContainer();
    const node = container && this.querySideUI(container, name);
    if (!container || !node) {
      return null;
    }
    const containerRect = container.getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    return {
      left: rect.left - containerRect.left,
      right: rect.right - containerRect.left,
      top: rect.top - containerRect.top,
      bottom: rect.bottom - containerRect.top,
    };
  };

  /**
   * How far the named side UIs reach into the canvas, in screen px, from
   * the left and the right: the part of the canvas they cover. Zero at a
   * side none of them is rendered at — e.g. with the sidebar closed, or on
   * phones, where it's an overlay that doesn't count as viewport UI — unless
   * a hidden one is reserved (see `ViewportOffsetsOptions.reserve`).
   */
  getSideInsets = (
    names: readonly ViewportUIName[],
    opts?: Pick<ViewportOffsetsOptions, "reserve">,
  ) => {
    const insets = { left: 0, right: 0 };
    const container = this.dependencies.getContainer();
    if (!container) {
      return insets;
    }
    const containerRect = container.getBoundingClientRect();
    for (const name of names) {
      const node = this.querySideUI(container, name);
      // MyOC: the UI measured in a top or bottom layout region reserves no
      // side inset
      let footprint: {
        side: "left" | "right" | "top" | "bottom";
        offset: number;
      } | null = null;
      if (node) {
        footprint = this.measureSide(node, containerRect);
        if (footprint.offset > 0) {
          this.uiLastMeasured.set(name, footprint);
        }
      } else if (
        opts?.reserve?.[name] &&
        this.app.editorInterface.formFactor !== "phone"
      ) {
        footprint = this.getReservedSide(name);
      }
      if (
        footprint &&
        (footprint.side === "left" || footprint.side === "right")
      ) {
        insets[footprint.side] = Math.max(
          insets[footprint.side],
          footprint.offset,
        );
      }
    }
    return insets;
  };

  /** How far the sidebar reaches into the canvas (see `getSideInsets`). */
  getSidebarInsets = () => this.getSideInsets(["sidebar"]);

  /**
   * Resolves user-supplied viewport offsets into concrete per-side pixel
   * values. Static sides take precedence over UI-derived sides.
   */
  resolveOffsets = (
    offsets: ViewportOffsets | undefined,
  ): Offsets | undefined => {
    if (!offsets) {
      return offsets;
    }

    const { ui, ...staticOffsets } = offsets;

    if (!ui) {
      return staticOffsets;
    }

    const uiOffsets = this.getOffsets(ui === true ? undefined : ui);

    return {
      top: staticOffsets.top ?? uiOffsets.top,
      right: staticOffsets.right ?? uiOffsets.right,
      bottom: staticOffsets.bottom ?? uiOffsets.bottom,
      left: staticOffsets.left ?? uiOffsets.left,
    };
  };

  /**
   * Measures the currently rendered editor UI and returns the usable viewport
   * offsets, including optional padding and reserved hidden surfaces.
   */
  getOffsets = (opts?: ViewportOffsetsOptions): Offsets => {
    const excalidrawContainer = this.dependencies.getContainer();
    const excalidrawContainerRect =
      excalidrawContainer?.getBoundingClientRect();
    const isRTL = getLanguage().rtl;

    const measuredOffsets = { top: 0, right: 0, bottom: 0, left: 0 };
    const renderedSurfaces = new Set<ViewportUIName>();

    if (excalidrawContainer && excalidrawContainerRect) {
      for (const node of excalidrawContainer.querySelectorAll<HTMLElement>(
        "[data-viewport-ui]",
      )) {
        const domRect = node.getBoundingClientRect();
        const regionRect = node
          .closest<HTMLElement>("[data-ui-layout-region]")
          ?.getBoundingClientRect();
        const visibleLeft = Math.max(
          domRect.left,
          excalidrawContainerRect.left,
          regionRect?.left ?? -Infinity,
        );
        const visibleTop = Math.max(
          domRect.top,
          excalidrawContainerRect.top,
          regionRect?.top ?? -Infinity,
        );
        const visibleRight = Math.min(
          domRect.right,
          excalidrawContainerRect.right,
          regionRect?.right ?? Infinity,
        );
        const visibleBottom = Math.min(
          domRect.bottom,
          excalidrawContainerRect.bottom,
          regionRect?.bottom ?? Infinity,
        );
        if (visibleRight <= visibleLeft || visibleBottom <= visibleTop) {
          continue;
        }
        const rect = {
          top: visibleTop - excalidrawContainerRect.top,
          right: visibleRight - excalidrawContainerRect.left,
          bottom: visibleBottom - excalidrawContainerRect.top,
          left: visibleLeft - excalidrawContainerRect.left,
          width: visibleRight - visibleLeft,
        };

        const name = node.dataset.viewportUiName as ViewportUIName | undefined;
        if (name) {
          renderedSurfaces.add(name);
        }

        switch (node.dataset.viewportUi as ViewportUIDock) {
          case "top":
            measuredOffsets.top = Math.max(measuredOffsets.top, rect.bottom);
            if (name && rect.bottom > 0) {
              this.uiLastMeasured.set(name, {
                side: "top",
                offset: rect.bottom,
              });
            }
            break;
          case "bottom":
            {
              const offset = this.app.state.height - rect.top;
              measuredOffsets.bottom = Math.max(measuredOffsets.bottom, offset);
              if (name && offset > 0) {
                this.uiLastMeasured.set(name, { side: "bottom", offset });
              }
            }
            break;
          case "side": {
            const { side, offset } = this.measureSide(
              node,
              excalidrawContainerRect,
            );

            measuredOffsets[side] = Math.max(measuredOffsets[side], offset);

            if (name && offset > 0) {
              this.uiLastMeasured.set(name, { side, offset });
            }
            break;
          }
        }
      }
    }

    if (opts?.reserve && this.app.editorInterface.formFactor !== "phone") {
      for (const name of ["stylesPanel", "sidebar"] as const) {
        if (opts.reserve[name] && !renderedSurfaces.has(name)) {
          const { side, offset } = this.getReservedSide(name);
          measuredOffsets[side] = Math.max(measuredOffsets[side], offset);
        }
      }
    }

    const padding = opts?.padding ?? 24;
    const topPadding = opts?.paddingTop ?? padding;
    const rightPadding =
      (isRTL ? opts?.paddingLeft : opts?.paddingRight) ?? padding;
    const bottomPadding = opts?.paddingBottom ?? padding;
    const leftPadding =
      (isRTL ? opts?.paddingRight : opts?.paddingLeft) ?? padding;

    const editorOffsets = {
      top: measuredOffsets.top + topPadding,
      right: measuredOffsets.right + rightPadding,
      bottom: measuredOffsets.bottom + bottomPadding,
      left: measuredOffsets.left + leftPadding,
    };

    return {
      top: opts?.top ?? editorOffsets.top,
      right: (isRTL ? opts?.left : opts?.right) ?? editorOffsets.right,
      bottom: opts?.bottom ?? editorOffsets.bottom,
      left: (isRTL ? opts?.right : opts?.left) ?? editorOffsets.left,
    };
  };

  /** Resolves the host-supplied initial viewport against restored scene data. */
  resolveInitialViewport = (
    opts: Omit<SetViewportOptions, "animation">,
    elementsMap: NonDeletedSceneElementsMap,
    appState: AppState,
  ) => {
    return resolveTargetViewport(
      opts,
      elementsMap,
      appState,
      // Initial state is resolved post-mount so UI-derived offsets measure
      // the actually-rendered editor UI.
      this.resolveOffsets(opts.offsets),
      this.app.props.viewRotationEnabled,
    ).viewport;
  };

  /**
   * Navigates to a target and optionally installs scroll/zoom constraints.
   * Navigating stops following a collaborator, as a user's pan does.
   */
  setViewport = (
    opts:
      | SetViewportOptions
      // no lock: these bounds are no box on the axes of the scene
      | Merge<
          SetViewportOptions,
          { target: Bounds | BoundsInView; lock?: undefined }
        >
      | null,
  ) => {
    if (opts === null) {
      this.cancelTransition();
      AnimationController.cancel(this.snapBackAnimationKey);
      this.snapBackDebounced.cancel();
      this.app.setState({
        scrollConstraints: null,
        shouldCacheIgnoreZoom: false,
      });
      return;
    }

    const { state } = this.app;
    // MyOC: a turn in progress goes on, so fit the view at its end
    const pendingRotation = this.app.rotate.getPendingRotation();
    const { viewport: viewportUpdate, type } = resolveTargetViewport(
      opts,
      this.app.scene.getNonDeletedElementsMap(),
      pendingRotation === null
        ? state
        : { ...state, viewpointRotation: pendingRotation },
      this.resolveOffsets(opts.offsets),
      this.app.props.viewRotationEnabled,
    );

    if (!viewportUpdate) {
      if (type === "link") {
        this.app.reportErrorToast(
          {
            code: "elementLinkNotFound",
            message: t("elementLink.notFound"),
          },
          { duration: 3000, closable: true },
        );
      }
      return;
    }

    // the view is about to show something other than what the followed
    // user sees
    this.app.requestUnfollow();

    const { viewpointFlip = state.viewpointFlip, viewpointRotation } =
      viewportUpdate;
    const isFlipped =
      viewpointFlip.horizontal !== state.viewpointFlip.horizontal ||
      viewpointFlip.vertical !== state.viewpointFlip.vertical;
    const duration =
      isFlipped || (opts.viewpoint && this.app.rotate.isMotionReduced())
        ? null
        : resolveAnimationDuration(opts.animation);
    const from = {
      scrollX: state.scrollX,
      scrollY: state.scrollY,
      zoom: state.zoom,
    };
    if (viewpointRotation === undefined) {
      this.app.rotate.releasePivot();
    } else {
      this.app.rotate.stop();
    }

    // A new programmatic navigation supersedes the previous one and starts
    // from whatever viewport its last rendered frame reached.
    this.cancelTransition();
    AnimationController.cancel(this.snapBackAnimationKey);
    this.snapBackDebounced.cancel();

    if (duration === null) {
      this.app.setState((state) => ({
        ...state,
        ...viewportUpdate,
        shouldCacheIgnoreZoom: false,
      }));
      return;
    }

    const { scrollX, scrollY, zoom, scrollConstraints } = viewportUpdate;
    const transition: NonNullable<AppViewport["activeTransition"]> = {
      // the flip does not change: that would not animate
      target: {
        scrollX,
        scrollY,
        zoom,
        scrollConstraints,
        ...(viewpointRotation !== undefined && { viewpointRotation }),
      },
      fromRotation: state.viewpointRotation,
    };
    this.activeTransition = transition;

    // The old lock has been superseded. Keep the new lock pending outside
    // AppState so it cannot constrain animation frames back toward either
    // endpoint, and install it together with the final viewport.
    if (this.app.state.scrollConstraints) {
      this.app.setState({ scrollConstraints: null });
    }

    animateToViewport(
      from,
      viewportUpdate,
      duration,
      this.scrollToContentAnimationKey,
      this.app.ownerWindow,
      (viewport, factor) => {
        if (this.activeTransition === transition) {
          const { viewpointRotation } = transition.target;
          this.app.setState((state) => ({
            ...viewport,
            viewpointRotation:
              viewpointRotation === undefined
                ? state.viewpointRotation
                : interpolateRotation(
                    transition.fromRotation,
                    viewpointRotation,
                    factor,
                  ),
          }));
        }
      },
      () => {
        if (this.activeTransition !== transition) {
          return;
        }

        this.activeTransition = null;
        this.land(transition.target);
      },
    );
  };

  private land = (
    target: NonNullable<AppViewport["activeTransition"]>["target"],
  ) => {
    this.app.setState((state) => ({
      ...state,
      ...target,
      // MyOC: the view may have been flipped or turned meanwhile
      ...constrainScrollState({ ...state, ...target }),
      shouldCacheIgnoreZoom: false,
    }));
  };

  /** MyOC: a flip of the view mirrors its angle, so a transition that turns the
   * view goes on to the mirrored angle */
  onViewFlip = () => {
    const transition = this.activeTransition;
    if (transition?.target.viewpointRotation !== undefined) {
      transition.fromRotation = -transition.fromRotation as Radians;
      transition.target = {
        ...transition.target,
        viewpointRotation: normalizeViewRotation(
          -transition.target.viewpointRotation as Radians,
        ),
      };
    }
  };

  /** MyOC: puts the view at the end of a transition that turns it, so that what
   * a new press starts is not turned */
  finishTurn = () => {
    if (this.activeTransition?.target.viewpointRotation !== undefined) {
      const { target } = this.activeTransition;
      this.cancelTransition();
      flushSync(() => this.land(target));
    }
  };

  /** Use when changing scrollX/scrollY/zoom based on user interaction. */
  translate = <K extends keyof AppState>(
    state:
      | AppState
      | Pick<AppState, K>
      | null
      | ((
          prevState: Readonly<AppState>,
          props: Readonly<AppProps>,
        ) => AppState | Pick<AppState, K> | null),
    opts?: {
      zoomPreConstrained?: boolean;
      preserveScrollConstraintsSnapBack?: boolean;
    },
  ) => {
    if (this.isLockedTransitionPending) {
      return false;
    }

    // a user gesture interrupting an animated `setViewport` takes over from
    // frames that draw from zoom-scaled bitmaps, and the completion handler
    // that would switch back to crisp ones no longer runs. Otherwise the
    // flag is left alone: wheel and touch zoom set it and clear it on a
    // debounce once the gesture is over, and a pan frame landing between two
    // zoom ticks must not force every element to be re-rasterized at the
    // in-progress zoom
    if (this.activeTransition) {
      this.app.setState({ shouldCacheIgnoreZoom: false });
    }
    this.cancelTransition();
    if (!opts?.preserveScrollConstraintsSnapBack) {
      AnimationController.cancel(this.snapBackAnimationKey);
    }
    this.app.requestUnfollow();

    this.app.setState((prevState, props) => {
      const update =
        typeof state === "function" ? state(prevState, props) : state;
      if (!update) {
        return null;
      }
      const nextState = { ...prevState, ...update };
      if (!nextState.scrollConstraints) {
        return update;
      }
      const zoomed =
        !opts?.zoomPreConstrained &&
        nextState.zoom.value !== prevState.zoom.value;
      const overscroll = zoomed ? 0 : nextState.scrollConstraints.overscroll;
      if (overscroll > 0) {
        this.snapBackDebounced();
      }
      return { ...nextState, ...constrainScrollState(nextState, overscroll) };
    });

    return true;
  };

  /** Moves the content by a screen vector, in px, on user interaction. */
  panBy = (screenVector: { x: number; y: number }) =>
    this.translate((state) => {
      const delta = viewportVectorToSceneVector(screenVector, state);
      return {
        scrollX: state.scrollX + delta.x,
        scrollY: state.scrollY + delta.y,
      };
    });

  /** Clamps the viewport into the active scroll constraints. */
  constrain = (overscroll = 0) => {
    this.app.setState((prevState) =>
      prevState.scrollConstraints
        ? constrainScrollState(prevState, overscroll)
        : null,
    );
  };

  /** Releases a held rubberband overscroll. */
  releaseOverscroll = () => {
    if (!this.app.state.scrollConstraints) {
      return;
    }
    this.snapBackDebounced.cancel();
    this.snapBack();
  };

  private snapBack = () => {
    if (this.app.unmounted || this.dependencies.isGestureActive()) {
      return;
    }
    snapBackToConstraints(
      this.app.state,
      (updater) => this.app.setState((state) => updater(state)),
      {
        scrollToContent: this.scrollToContentAnimationKey,
        snapBack: this.snapBackAnimationKey,
      },
      this.app.ownerWindow,
    );
  };

  private snapBackDebounced = debounce(
    this.snapBack,
    SCROLL_CONSTRAINTS_SNAP_BACK_DELAY,
  );

  private cancelTransition = () => {
    this.activeTransition = null;
    AnimationController.cancel(this.scrollToContentAnimationKey);
  };

  destroy = () => {
    this.cancelTransition();
    AnimationController.cancel(this.snapBackAnimationKey);
    this.snapBackDebounced.cancel();
  };
}
