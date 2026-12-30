import {
  applyDarkModeFilter,
  COLOR_WHITE,
  isAndroid,
  isIOS,
  THEME,
} from "@excalidraw/common";

import { getDotGridCSS } from "./dotGrid";
import { renderLineGrid } from "./staticScene";

import type { StaticSceneRenderConfig } from "../scene/types";
import type { DotGridCSS } from "./dotGrid";

type GroundConfig = Pick<
  StaticSceneRenderConfig,
  "scale" | "appState" | "renderConfig"
>;

/** ms without another size of the dots until they show again. More than the
 * time between two steps of a gesture on a slow device. */
const DOTS_DELAY = 300;

/**
 * MyOC: what lies under the elements: the background color, and the dots or
 * the line grid. A canvas of the size of the view takes a lot of memory on a
 * dense screen, so the color and the dots are CSS. The lines need a canvas,
 * which exists only while they show.
 */
export class Ground {
  readonly element: HTMLElement;
  private readonly dots: HTMLElement;
  private grid: HTMLCanvasElement | null = null;
  /** what the dots look like now, also while they are away */
  private lastDots: DotGridCSS | null = null;
  /** the zoom, the rotation and the size of the view of `lastDots` */
  private dotsView = "";
  /** set while the dots are away */
  private dotsTimer: { id: number; window: Window } | null = null;

  constructor(private readonly document: Document) {
    this.element = document.createElement("div");
    this.element.className = "excalidraw__ground";
    this.dots = document.createElement("div");
    this.dots.className = "excalidraw__dots";
    this.element.append(this.dots);
  }

  /** `gridScale` is the resolution of the line grid. */
  update({ scale, appState, renderConfig }: GroundConfig, gridScale: number) {
    const { style } = this.element;
    style.width = `${appState.width}px`;
    style.height = `${appState.height}px`;
    // a color that is not valid is ignored, and leaves the one before it
    style.backgroundColor = COLOR_WHITE;
    style.backgroundColor = getBackgroundColor(appState);

    const dots =
      renderConfig.renderDotGrid && !renderConfig.renderGrid
        ? getDotGridCSS(
            appState,
            scale,
            renderConfig,
            this.document.defaultView ?? window,
          )
        : null;
    this.updateDots(dots, appState);

    if (!renderConfig.renderGrid) {
      this.removeGrid();
      return;
    }
    if (!this.grid) {
      this.grid = this.document.createElement("canvas");
      this.grid.className = "excalidraw__canvas";
      this.element.append(this.grid);
    }
    const width = Math.floor(appState.width * gridScale);
    const height = Math.floor(appState.height * gridScale);
    if (this.grid.width !== width || this.grid.height !== height) {
      this.grid.width = width;
      this.grid.height = height;
    }
    this.grid.style.width = style.width;
    this.grid.style.height = style.height;
    this.grid.style.imageRendering = gridScale === scale ? "" : "auto";
    renderLineGrid({
      canvas: this.grid,
      scale: gridScale,
      appState,
      renderConfig,
    });
  }

  /**
   * In a turned view, the dots have a layer of their own (see `getDotGridCSS`).
   * Each step of a zoom or a turn gives it another size, and so a new picture of
   * up to 34 MB on an iPad. Safari then emptied all pictures of the page. So on
   * iPads and phones the dots are away until the size stays the same, as it does
   * in a pan.
   */
  private updateDots(
    dots: DotGridCSS | null,
    { zoom, viewpointRotation, width, height }: GroundConfig["appState"],
  ) {
    // all that the size depends on
    const view = [zoom.value, viewpointRotation, width, height].join();
    const isNewSize = view !== this.dotsView;
    this.dotsView = view;
    this.lastDots = dots;
    if (isNewSize && dots?.willChange && (isIOS || isAndroid)) {
      this.clearDotsTimer();
      this.dots.hidden = true;
      const ownerWindow = this.document.defaultView ?? window;
      this.dotsTimer = {
        window: ownerWindow,
        id: ownerWindow.setTimeout(() => {
          this.dotsTimer = null;
          this.showDots();
        }, DOTS_DELAY),
      };
    } else if (!this.dotsTimer || !dots?.willChange) {
      this.clearDotsTimer();
      this.showDots();
    }
  }

  private showDots() {
    this.dots.hidden = !this.lastDots;
    Object.assign(this.dots.style, this.lastDots);
  }

  private clearDotsTimer() {
    if (this.dotsTimer) {
      this.dotsTimer.window.clearTimeout(this.dotsTimer.id);
      this.dotsTimer = null;
    }
  }

  /** Frees the memory and the timer. The next update starts again from here. */
  reset() {
    this.clearDotsTimer();
    this.lastDots = null;
    this.dotsView = "";
    this.removeGrid();
  }

  /** Fills a canvas of 1 x 1 with the color at a point, in CSS px. The dots are
   * left out. */
  drawColorAt(context: CanvasRenderingContext2D, x: number, y: number) {
    context.fillStyle = this.element.style.backgroundColor || "transparent";
    context.fillRect(0, 0, 1, 1);
    if (this.grid) {
      const scale = this.grid.width / parseFloat(this.grid.style.width);
      context.drawImage(
        this.grid,
        Math.floor(x * scale),
        Math.floor(y * scale),
        1,
        1,
        0,
        0,
        1,
        1,
      );
    }
  }

  private removeGrid() {
    if (this.grid) {
      this.grid.width = 0;
      this.grid.height = 0;
      this.grid.remove();
      this.grid = null;
    }
  }
}

const getBackgroundColor = ({
  theme,
  viewBackgroundColor,
}: GroundConfig["appState"]) =>
  !viewBackgroundColor || viewBackgroundColor === "transparent"
    ? "transparent"
    : applyDarkModeFilter(viewBackgroundColor, theme === THEME.DARK);
