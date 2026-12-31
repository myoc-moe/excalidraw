import React, { useEffect, useRef, useState } from "react";

import { isShallowEqual } from "@excalidraw/common";
import {
  elementWithCanvasCache,
  hasActiveGifDecode,
} from "@excalidraw/element";

import type {
  NonDeletedExcalidrawElement,
  NonDeletedSceneElementsMap,
} from "@excalidraw/element/types";

import { isRenderThrottlingEnabled, promptEditors } from "../../reactUtils";
import { GROUND_CONFIG_KEYS } from "../../renderer/canvasLayers";
import { createSceneBackend } from "../../renderer/sceneBackend";
import { renderStaticScene } from "../../renderer/staticScene";

import type { SceneBackend } from "../../renderer/sceneBackend";
import type {
  LayeredSceneRenderConfig,
  RenderableElementsMap,
  StaticCanvasRenderConfig,
} from "../../scene/types";
import type {
  AppClassProperties,
  AppState,
  SceneRenderer,
  StaticCanvasAppState,
} from "../../types";
import type { RoughCanvas } from "roughjs/bin/canvas";

/** MyOC: what a repaint without new props is for.
 * - `content`: the picture of an element changed, e.g. its image loaded
 * - `frame`: the next frame of a GIF or a cross-fade
 * - `sharpness`: the same picture with more detail
 * - `panEnd`: the last drawing was moved, and can be drawn at its place now */
export type StaticCanvasRepaint = "content" | "frame" | "sharpness" | "panEnd";

type StaticCanvasProps = {
  app: AppClassProperties;
  canvas: HTMLCanvasElement;
  rc: RoughCanvas;
  elementsMap: RenderableElementsMap;
  allElementsMap: NonDeletedSceneElementsMap;
  visibleElements: readonly NonDeletedExcalidrawElement[];
  canvasNonce: string;
  selectionNonce: number | undefined;
  scale: number;
  appState: StaticCanvasAppState;
  renderConfig: StaticCanvasRenderConfig;
  renderer: SceneRenderer;
};

const readGroundColors = (
  wrapper: HTMLElement,
  renderConfig: StaticCanvasRenderConfig,
) => {
  const style = getComputedStyle(wrapper);
  const read = (name: string) => style.getPropertyValue(name).trim();
  return {
    gridColorBold: read("--color-grid-bold"),
    gridColorRegular: read("--color-grid-regular"),
    // MyOC: a color from `dotGrid.style` wins over the CSS vars
    dotGridColor: renderConfig.dotGridColor || read("--color-dot-grid"),
    dotGridBoldColor:
      renderConfig.dotGridBoldColor || read("--color-dot-grid-bold"),
  };
};

const StaticCanvas = (props: StaticCanvasProps) => {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const isComponentMounted = useRef(false);
  const propsRef = useRef(props);
  const renderCanvasRef = useRef<() => void>(() => {});
  const transitionFrameRef = useRef<number | null>(null);
  propsRef.current = props;

  /** MyOC: see `StaticSceneLayers` */
  const versionRef = useRef({ content: 0, frame: 0 });
  const versionPropsRef = useRef(props);
  const colorsRef = useRef<
    ({ frame: number } & ReturnType<typeof readGroundColors>) | null
  >(null);

  const renderCanvas = React.useCallback(() => {
    const currentProps = propsRef.current;
    const versionProps = versionPropsRef.current;
    versionPropsRef.current = currentProps;
    if (!hasSameContent(versionProps, currentProps)) {
      versionRef.current.content++;
      versionRef.current.frame++;
    } else if (!hasSameFrame(versionProps, currentProps)) {
      versionRef.current.frame++;
    }
    const wrapper = wrapperRef.current;
    if (!wrapper) {
      return;
    }

    // they only change with the theme or the host, and reading them on
    // each step of a pan makes the browser compute the styles again
    const canReuseColors =
      !!currentProps.app.canvasLayers.backend &&
      colorsRef.current?.frame === versionRef.current.frame &&
      currentProps.appState.theme === versionProps.appState.theme &&
      currentProps.renderConfig.dotGridColor ===
        versionProps.renderConfig.dotGridColor &&
      currentProps.renderConfig.dotGridBoldColor ===
        versionProps.renderConfig.dotGridBoldColor;
    if (!canReuseColors) {
      colorsRef.current = {
        frame: versionRef.current.frame,
        ...readGroundColors(wrapper, currentProps.renderConfig),
      };
    }
    const { gridColorBold, gridColorRegular, dotGridColor, dotGridBoldColor } =
      colorsRef.current!;

    const scene: LayeredSceneRenderConfig = {
      canvas: currentProps.canvas,
      rc: currentProps.rc,
      scale: currentProps.scale,
      elementsMap: currentProps.elementsMap,
      allElementsMap: currentProps.allElementsMap,
      visibleElements: currentProps.visibleElements,
      appState: currentProps.appState,
      renderConfig: {
        ...currentProps.renderConfig,
        gridColorBold,
        gridColorRegular,
        dotGridColor,
        dotGridBoldColor,
      },
      layers: {
        canvasLayers: currentProps.app.canvasLayers,
        ...versionRef.current,
      },
    };
    const { canvasLayers } = currentProps.app;
    if (canvasLayers.backend) {
      canvasLayers.renderWithBackend(scene);
    } else {
      renderStaticScene(scene, isRenderThrottlingEnabled());
    }

    const transitionDuration =
      currentProps.renderConfig.imageTransitionDuration ?? 0;
    const hasActiveTransition =
      transitionDuration > 0 &&
      currentProps.visibleElements.some((element) => {
        if (
          element.type !== "image" ||
          !element.fileId ||
          // shows its thumbnail until a worker is done
          currentProps.renderConfig.zoomRedraw?.isPending(element)
        ) {
          return false;
        }
        const transitionStart = currentProps.renderConfig.imageCache.get(
          element.fileId,
        )?.transitionStart;
        return (
          transitionStart !== undefined &&
          performance.now() - transitionStart < transitionDuration
        );
      });
    const hasActiveGifDecodeInRender = hasActiveGifDecode(
      currentProps.visibleElements,
      currentProps.renderConfig.imageCache,
    );

    if (
      (hasActiveTransition || hasActiveGifDecodeInRender) &&
      transitionFrameRef.current === null
    ) {
      transitionFrameRef.current = requestAnimationFrame(() => {
        transitionFrameRef.current = null;
        versionRef.current.frame++;
        renderCanvasRef.current();
      });
    }
  }, []);
  renderCanvasRef.current = renderCanvas;

  const [hasBackend, setHasBackend] = useState(false);
  /** the wanted one does not work here */
  const isCanvas2DForced = useRef(false);
  const wantedRenderer = useRef<SceneRenderer>("canvas");

  useEffect(() => {
    if (props.app.canvasLayers.backend) {
      // its canvas follows the size of the view
      return;
    }
    props.canvas.style.width = `${props.appState.width}px`;
    props.canvas.style.height = `${props.appState.height}px`;
    props.canvas.width = props.appState.width * props.scale;
    props.canvas.height = props.appState.height * props.scale;
  }, [
    props.app,
    props.appState.height,
    props.appState.width,
    props.canvas,
    props.scale,
    hasBackend,
  ]);

  useEffect(() => {
    const wrapper = wrapperRef.current;
    if (!wrapper) {
      return;
    }

    const canvas = props.canvas;

    if (!isComponentMounted.current) {
      isComponentMounted.current = true;

      props.app.canvasLayers.mount(wrapper, canvas);
      canvas.classList.add("excalidraw__canvas", "static");
    }

    // React's strict mode unmounts the editor once, which ends the backend
    const { app, renderer } = props;
    if (
      wantedRenderer.current !== renderer ||
      (renderer !== "canvas" &&
        !app.canvasLayers.backend &&
        !isCanvas2DForced.current)
    ) {
      wantedRenderer.current = renderer;
      const setBackend = (backend: SceneBackend | null) => {
        const last = app.canvasLayers.backend;
        app.canvasLayers.setBackend(backend);
        last?.destroy();
        isCanvas2DForced.current = !backend;
        if (backend) {
          promptEditors.add(app);
          // all that Canvas 2D has in memory
          app.lateImages.release();
          app.zoomRedraw.destroy();
          elementWithCanvasCache.release(app.renderEnvironment);
          for (const element of app.scene.getNonDeletedElements()) {
            elementWithCanvasCache.remove(element);
          }
        } else {
          promptEditors.delete(app);
          if (last) {
            // the photos that the backend has loaded itself
            app.lateImages.schedule();
          }
        }
        setHasBackend(!!backend);
        if (!backend && renderer !== "canvas") {
          app.props.onRendererFallback?.();
        }
      };
      setBackend(
        createSceneBackend(renderer, app, () => {
          if (app.canvasLayers.backend) {
            setBackend(null);
          }
        }),
      );
    }

    if (hasBackend !== !!app.canvasLayers.backend) {
      // The next render comes at once, with the size of the canvas. A draw now
      // would count as the one that shows, and the new size clears it.
      return;
    }
    renderCanvas();
  });

  useEffect(() => {
    let scheduledFrame: number | null = null;
    const unsubscribe = props.app.imagePlaceholderUpdateEmitter.on(
      (repaint) => {
        const isNewFrame =
          repaint === "sharpness"
            ? // during a zoom, more detail waits for its end
              !propsRef.current.appState.shouldCacheIgnoreZoom
            : // when the pan goes on before the draw, there is nothing to draw
              repaint !== "panEnd";
        if (isNewFrame) {
          versionRef.current.frame++;
          if (repaint !== "frame" && repaint !== "sharpness") {
            versionRef.current.content++;
          }
        }
        if (scheduledFrame !== null) {
          return;
        }
        scheduledFrame = requestAnimationFrame(() => {
          scheduledFrame = null;
          renderCanvas();
        });
      },
    );

    return () => {
      unsubscribe();
      if (scheduledFrame !== null) {
        cancelAnimationFrame(scheduledFrame);
      }
    };
  }, [props.app, renderCanvas]);

  useEffect(
    () => () => {
      if (transitionFrameRef.current !== null) {
        cancelAnimationFrame(transitionFrameRef.current);
      }
    },
    [],
  );

  // MyOC: a host can hold on to a closed editor, and so to its canvas. Not in
  // `componentWillUnmount` of the editor: React also calls that when a Suspense
  // boundary only hides it, and does not set the size again after that.
  const { canvas } = props;
  useEffect(
    () => () => {
      canvas.width = 0;
      canvas.height = 0;
    },
    [canvas],
  );

  return <div className="excalidraw__canvas-wrapper" ref={wrapperRef} />;
};

const getRelevantAppStateProps = (appState: AppState): StaticCanvasAppState => {
  const relevantAppStateProps = {
    zoom: appState.zoom,
    scrollX: appState.scrollX,
    scrollY: appState.scrollY,
    width: appState.width,
    height: appState.height,
    viewpointFlip: appState.viewpointFlip,
    viewpointRotation: appState.viewpointRotation,
    viewModeEnabled: appState.viewModeEnabled,
    openDialog: appState.openDialog,
    hoveredElementIds: appState.hoveredElementIds,
    offsetLeft: appState.offsetLeft,
    offsetTop: appState.offsetTop,
    theme: appState.theme,
    shouldCacheIgnoreZoom: appState.shouldCacheIgnoreZoom,
    viewBackgroundColor: appState.viewBackgroundColor,
    exportScale: appState.exportScale,
    selectedElementsAreBeingDragged: appState.selectedElementsAreBeingDragged,
    gridSize: appState.gridSize,
    gridStep: appState.gridStep,
    frameRendering: appState.frameRendering,
    selectedElementIds: appState.selectedElementIds,
    frameToHighlight: appState.frameToHighlight,
    editingGroupId: appState.editingGroupId,
    currentHoveredFontFamily: appState.currentHoveredFontFamily,
    croppingElementId: appState.croppingElementId,
    suggestedBinding: appState.suggestedBinding,
  };

  return relevantAppStateProps;
};

/** MyOC: whether every element still has the same picture */
const hasSameContent = (
  prevProps: StaticCanvasProps,
  nextProps: StaticCanvasProps,
) =>
  prevProps === nextProps ||
  (prevProps.canvasNonce === nextProps.canvasNonce &&
    prevProps.appState.theme === nextProps.appState.theme &&
    // the link icons are filled with it
    prevProps.appState.viewBackgroundColor ===
      nextProps.appState.viewBackgroundColor &&
    prevProps.appState.frameRendering === nextProps.appState.frameRendering &&
    isShallowEqual(
      getContentConfig(prevProps.renderConfig),
      getContentConfig(nextProps.renderConfig),
    ));

/** The rest is either on the ground, where a host can change the dots with the
 * zoom, or `spoiler`. That one is new with each step of a rotation, to keep the
 * label of a hidden image level. During a zoom the label turns with the image.
 * Hiding an image and a hovered label repaint through the emitter. */
const getContentConfig = (renderConfig: StaticCanvasRenderConfig) => {
  const { spoiler, ...config } = renderConfig;
  for (const key of GROUND_CONFIG_KEYS) {
    delete config[key as keyof typeof config];
  }
  return config;
};

/** MyOC: whether nothing but the view and the ground changed */
const hasSameFrame = (
  prevProps: StaticCanvasProps,
  nextProps: StaticCanvasProps,
) =>
  prevProps === nextProps ||
  (prevProps.scale === nextProps.scale &&
    isShallowEqual(
      getFrameAppState(prevProps.appState as AppState),
      getFrameAppState(nextProps.appState as AppState),
    ) &&
    // a new map with each change of the view. A text that is edited is not
    // in it, with no change of the nonce.
    hasSameElements(prevProps.elementsMap, nextProps.elementsMap));

const getFrameAppState = (appState: AppState) => {
  const {
    zoom,
    scrollX,
    scrollY,
    viewpointRotation,
    shouldCacheIgnoreZoom,
    viewBackgroundColor,
    gridSize,
    gridStep,
    ...rest
  } = getRelevantAppStateProps(appState);
  return rest;
};

const hasSameElements = (
  a: RenderableElementsMap,
  b: RenderableElementsMap,
) => {
  if (a === b) {
    return true;
  }
  if (a.size !== b.size) {
    return false;
  }
  for (const [id, element] of a) {
    if (b.get(id) !== element) {
      return false;
    }
  }
  return true;
};

const areEqual = (
  prevProps: StaticCanvasProps,
  nextProps: StaticCanvasProps,
) => {
  if (
    prevProps.canvasNonce !== nextProps.canvasNonce ||
    prevProps.scale !== nextProps.scale ||
    prevProps.renderer !== nextProps.renderer ||
    // we need to memoize on elementsMap because they may have renewed
    // even if canvasNonce didn't change (e.g. we filter elements out based
    // on appState)
    prevProps.elementsMap !== nextProps.elementsMap ||
    prevProps.visibleElements !== nextProps.visibleElements
  ) {
    return false;
  }

  return (
    isShallowEqual(
      // asserting AppState because we're being passed the whole AppState
      // but resolve to only the StaticCanvas-relevant props
      getRelevantAppStateProps(prevProps.appState as AppState),
      getRelevantAppStateProps(nextProps.appState as AppState),
    ) && isShallowEqual(prevProps.renderConfig, nextProps.renderConfig)
  );
};

export default React.memo(StaticCanvas, areEqual);
