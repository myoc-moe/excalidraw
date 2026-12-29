#!/usr/bin/env node

/**
 * Measures the memory of all canvases on a board of 200 large photos, in
 * Chromium with the demo app of this checkout and the screen and the user agent
 * of an iPad: the view moves over the whole board, at several zoom levels.
 * Says nothing about WebKit itself, only how much the editor asks for.
 *
 *   yarn test:canvas-memory [--root <other checkout>] [--out dir]
 */

/* global WeakRef */

import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { chromium } from "playwright";

const { values: args } = parseArgs({
  options: {
    // measures that checkout, e.g. one from before a change
    root: { type: "string" },
    // writes pictures there
    out: { type: "string" },
  },
});

const ROOT = path.resolve(
  args.root ?? path.join(path.dirname(fileURLToPath(import.meta.url)), ".."),
);
const COLUMNS = 20;
const ROWS = 10;
const STEP = { x: 850, y: 650 };
const MB = 1024 * 1024;
/** the limit on iPads and phones, and the small copies of all photos */
const MAX_ELEMENT_BYTES = (128 + (COLUMNS * ROWS) / 16) * MB;
/** more than any iPad gives a page. The check stops there, before the machine
 * has no memory left. */
const STOP_ABOVE = 2048 * MB;

/** photos of 4000 x 3000 on a grid, each 800 x 600 on the board */
const createScene = async ({ root, columns, rows, step }) => {
  const { restoreElements } = await import(
    `/@fs${root}/packages/excalidraw/index.tsx`
  );
  const { elementWithCanvasCache } = await import(
    `/@fs${root}/packages/element/src/index.ts`
  );
  window.elementWithCanvasCache = elementWithCanvasCache;
  const pictures = [];
  for (const hue of [20, 140, 220, 300]) {
    const canvas = document.createElement("canvas");
    canvas.width = 4000;
    canvas.height = 3000;
    const context = canvas.getContext("2d");
    for (let y = 0; y < 30; y++) {
      for (let x = 0; x < 40; x++) {
        context.fillStyle = `hsl(${hue + x * 2}, 70%, ${
          25 + ((x + y) % 2) * 20 + y
        }%)`;
        context.fillRect(x * 100, y * 100, 100, 100);
      }
    }
    pictures.push(
      await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg")),
    );
    canvas.width = 0;
  }
  const files = [];
  const elements = [];
  for (let index = 0; index < columns * rows; index++) {
    files.push({
      id: `file${index}`,
      mimeType: "image/jpeg",
      blob: pictures[index % pictures.length],
      created: 1,
    });
    elements.push({
      type: "image",
      id: `image${index}`,
      fileId: `file${index}`,
      status: "saved",
      x: (index % columns) * step.x,
      y: Math.floor(index / columns) * step.y,
      width: 800,
      height: 600,
    });
  }
  window.h.app.api.addFiles(files);
  window.h.app.api.updateScene({ elements: restoreElements(elements, null) });
};

/** counts every canvas that the garbage collector has not taken */
const watchCanvases = () => {
  const refs = new Set();
  const { createElement } = Document.prototype;
  Document.prototype.createElement = function (name, ...rest) {
    const element = createElement.call(this, name, ...rest);
    if (String(name).toLowerCase() === "canvas") {
      refs.add(new WeakRef(element));
    }
    return element;
  };
  window.getCanvasBytes = () => {
    let bytes = 0;
    for (const ref of refs) {
      const canvas = ref.deref();
      if (canvas) {
        bytes += canvas.width * canvas.height * 4;
      } else {
        refs.delete(ref);
      }
    }
    return bytes;
  };
};

const port = await new Promise((resolve) => {
  const server = net.createServer().listen(0, () => {
    const { port } = server.address();
    server.close(() => resolve(port));
  });
});
const server = spawn(
  path.join(ROOT, "node_modules/.bin/vite"),
  ["--port", String(port), "--strictPort"],
  {
    cwd: path.join(ROOT, "excalidraw-app"),
    stdio: "ignore",
    // the config opens a browser
    env: { ...process.env, BROWSER: "none" },
  },
);
let failures = 0;
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH,
    args: ["--js-flags=--expose-gc"],
  });
  const url = `http://localhost:${port}`;
  for (let attempt = 0; ; attempt++) {
    try {
      await fetch(url);
      break;
    } catch (error) {
      if (attempt > 100) {
        throw error;
      }
      await sleep(200);
    }
  }
  // an iPad of 11 inch
  const context = await browser.newContext({
    viewport: { width: 1194, height: 834 },
    deviceScaleFactor: 2,
    hasTouch: true,
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  });
  const page = await context.newPage();
  page.on("pageerror", (error) => {
    failures++;
    console.error(`FAIL page error: ${error.message}`);
  });
  await page.addInitScript(watchCanvases);
  await page.goto(url);
  await page.waitForFunction(
    () => window.h?.app?.api && !window.h.state.isLoading,
  );
  /** Shows the corner where four photos meet, and measures the frames until all
   * four are sharp. */
  const moveTo = (zoom, column, row) =>
    page.evaluate(
      async ({ zoom, x, y, ids }) => {
        const { width, height } = window.h.state;
        window.h.app.setState({
          zoom: { value: zoom },
          scrollX: width / 2 / zoom - x,
          scrollY: height / 2 / zoom - y,
        });
        const isSharp = (id) =>
          window.elementWithCanvasCache.get(
            window.h.elements.find((element) => element.id === id),
          )?.zoomValue === zoom;
        const start = performance.now();
        let last = start;
        let longest = 0;
        while (!ids.every(isSharp)) {
          const now = await new Promise((resolve) =>
            requestAnimationFrame(() => resolve(performance.now())),
          );
          longest = Math.max(longest, now - last);
          last = now;
          if (now - start > 10_000) {
            throw new Error(`${ids} are not sharp`);
          }
        }
        return { longest, total: last - start };
      },
      {
        zoom,
        x: column * STEP.x - 25,
        y: row * STEP.y - 25,
        ids: [row - 1, row].flatMap((photoRow) =>
          [column - 1, column].map(
            (photoColumn) => `image${photoRow * COLUMNS + photoColumn}`,
          ),
        ),
      },
    );
  // no photo is in the view while they load
  await page.evaluate(() =>
    window.h.app.setState({ scrollX: 9000, scrollY: 9000 }),
  );
  await page.evaluate(createScene, {
    root: ROOT,
    columns: COLUMNS,
    rows: ROWS,
    step: STEP,
  });
  await page.waitForFunction(
    (count) =>
      window.h.app.imageCache.size === count &&
      [...window.h.app.imageCache.values()].every(
        ({ image }) => !(image instanceof Promise),
      ),
    COLUMNS * ROWS,
  );

  boards: for (const zoom of [1, 2, 4]) {
    const start = performance.now();
    let largest = 0;
    let largestOfElements = 0;
    // the middle of each corner where four photos meet, so that the view shows
    // as many as it can
    // (at a higher zoom, two of the rows are far above any limit already)
    for (let row = 1; row < (zoom === 1 ? ROWS : 4); row += 2) {
      for (let step = 1; step < COLUMNS; step += 2) {
        const column = row % 4 === 1 ? step : COLUMNS - step;
        await moveTo(zoom, column, row);
        const [all, ofElements] = await page.evaluate(() => {
          window.gc();
          let bytes = 0;
          for (const element of window.h.elements) {
            const cached = window.elementWithCanvasCache.get(element);
            if (cached) {
              bytes += cached.canvas.width * cached.canvas.height * 4;
            }
          }
          return [window.getCanvasBytes(), bytes];
        });
        largest = Math.max(largest, all);
        largestOfElements = Math.max(largestOfElements, ofElements);
        if (largest > STOP_ABOVE) {
          failures++;
          console.error(
            `FAIL zoom ${zoom * 100}%: ${Math.round(largest / MB)} MB after ${
              ((row - 1) / 2) * (COLUMNS / 2) + (step + 1) / 2
            } views`,
          );
          break boards;
        }
      }
    }
    const isOk = largestOfElements <= MAX_ELEMENT_BYTES;
    if (!isOk) {
      failures++;
    }
    console.info(
      `${isOk ? "ok  " : "FAIL"} zoom ${zoom * 100}%: all canvases ${Math.round(
        largest / MB,
      )} MB, of which photos ${Math.round(
        largestOfElements / MB,
      )} MB (${Math.round((performance.now() - start) / 1000)} s)`,
    );
  }

  // back to photos whose canvases were dropped, as at the end of a pan
  const takePicture = async (name) => {
    if (args.out) {
      fs.mkdirSync(args.out, { recursive: true });
      await page.screenshot({ path: path.join(args.out, `${name}.png`) });
    }
  };
  await moveTo(1, 5, 5);
  for (let column = 7; column < COLUMNS; column += 2) {
    await moveTo(1, column, 5);
  }
  // the photos at the first place are small copies now, until a worker is done
  await page.evaluate(() => {
    const { zoomRedraw } = window.h.app;
    zoomRedraw.reducedImages.destroy();
    window.request = zoomRedraw.reducedImages.request;
    zoomRedraw.reducedImages.request = () => {};
  });
  const wait = moveTo(1, 5, 5);
  await sleep(500);
  await takePicture("back");
  await page.evaluate(() => {
    const { zoomRedraw } = window.h.app;
    zoomRedraw.reducedImages.request = window.request;
    window.h.app.imagePlaceholderUpdateEmitter.trigger("sharpness");
  });
  await wait;
  await takePicture("back-sharp");
  for (const [zoom, column] of [
    [1, 13],
    [2, 7],
    [4, 11],
  ]) {
    await moveTo(zoom, 3, 3);
    const { longest, total } = await moveTo(zoom, column, 1);
    console.info(
      `back to dropped photos at ${zoom * 100}%: sharp after ${Math.round(
        total,
      )} ms, longest frame ${Math.round(longest)} ms`,
    );
  }

  // a zoom out from there shows the dropped photos at the edges
  await moveTo(2, 7, 5);
  await sleep(500);
  await page.evaluate(async () => {
    const { width, height, scrollX, scrollY } = window.h.state;
    const zoom = 0.5;
    window.h.app.setState({
      zoom: { value: zoom },
      scrollX: scrollX + width / 2 / zoom - width / 2 / 2,
      scrollY: scrollY + height / 2 / zoom - height / 2 / 2,
      shouldCacheIgnoreZoom: true,
    });
  });
  await sleep(100);
  const isMoved = await page
    .locator("canvas.static")
    .evaluate((canvas) => canvas.style.transform !== "");
  console.info(`zoom out: the overview fills the edges: ${isMoved}`);
  if (!isMoved) {
    failures++;
  }
  await takePicture("zoom-out");
} finally {
  await browser?.close();
  server.kill();
}
process.exitCode = failures ? 1 : 0;
