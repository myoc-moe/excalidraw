#!/usr/bin/env node

/**
 * Checks the canvas layers (`packages/excalidraw/renderer/canvasLayers.ts`) in
 * Chromium or Firefox, with the demo app of this checkout:
 *
 * - in the middle of a zoom, the moved drawing lines up with a full redraw at
 *   the same view
 * - a wheel zoom draws the scene canvas only when it ends
 * - each step of a move without an overview shows all of the view
 * - the selection and the text editor stay on the scene during a pan
 * - after a zoom, the picture is the one of an editor that never moved a
 *   drawing and has no workers, so that it draws the original images: this
 *   build, or the build at `--base <url>`. A fault of the layers at rest is in
 *   both, and only shows against a build from before them (`--base`).
 * - the background color and the dots are the same on a page from right to left
 *   and with forced colors (the contrast themes of Windows)
 * - workers turn a photo upright that has an EXIF rotation. Chromium also runs
 *   with the user agent of Safari, for the check that other browsers make
 *   first. That says nothing about WebKit itself.
 *
 *   yarn test:zoom [--browser firefox] [--base http://localhost:3001] [--out dir]
 */

import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { chromium, firefox } from "playwright";

const { values: args } = parseArgs({
  options: {
    browser: { type: "string", default: "chromium" },
    base: { type: "string" },
    // writes the compared pictures there
    out: { type: "string" },
  },
});

if (!["chromium", "firefox"].includes(args.browser)) {
  throw new Error(`--browser ${args.browser}: use chromium or firefox`);
}
const isFirefox = args.browser === "firefox";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const VIEW = { width: 800, height: 600 };
const SCALE = 2;

/** the scene is 2000 x 1400 with its middle at 1000, 700 */
const createScene = async (root) => {
  const { restoreElements } = await import(
    `/@fs${root}/packages/excalidraw/index.tsx`
  );
  const files = [];
  for (const [index, hue] of [20, 140, 220, 300].entries()) {
    const canvas = document.createElement("canvas");
    canvas.width = 1600;
    canvas.height = 1200;
    const context = canvas.getContext("2d");
    for (let y = 0; y < 6; y++) {
      for (let x = 0; x < 8; x++) {
        context.fillStyle = `hsl(${hue + x * 8}, 70%, ${25 + y * 9}%)`;
        context.fillRect(x * 200, y * 200, 200, 200);
      }
    }
    context.fillStyle = "white";
    context.fillRect(100, 100, 300, 120);
    let dataURL = canvas.toDataURL("image/jpeg");
    if (index === 3) {
      // EXIF orientation 6, as a portrait photo of a phone
      const exif =
        "\xff\xe1\x00\x22Exif\0\0MM\0*\0\0\0\x08\0\x01\x01\x12\0\x03\0\0\0\x01\0\x06\0\0\0\0\0\0";
      const bytes = atob(dataURL.split(",")[1]);
      dataURL = `data:image/jpeg;base64,${btoa(
        bytes.slice(0, 2) + exif + bytes.slice(2),
      )}`;
    }
    files.push({
      id: `file${index}`,
      mimeType: "image/jpeg",
      dataURL,
      created: 1,
    });
  }
  const image = (index, x, y, extra) => ({
    type: "image",
    id: `image${index}`,
    fileId: `file${index}`,
    status: "saved",
    x,
    y,
    width: 400,
    height: 300,
    ...extra,
  });
  const shape = (type, id, x, y, extra) => ({
    type,
    id,
    x,
    y,
    width: 260,
    height: 180,
    strokeWidth: 4,
    strokeColor: "#1971c2",
    backgroundColor: "#ffc9c9",
    fillStyle: "solid",
    roughness: 0,
    seed: 1,
    ...extra,
  });
  const text = (id, x, y, value) => ({
    type: "text",
    id,
    x,
    y,
    width: 330,
    height: 50,
    fontSize: 40,
    fontFamily: 2,
    text: value,
    originalText: value,
    strokeColor: "#e03131",
  });
  const elements = restoreElements(
    [
      shape("rectangle", "below", 850, 520, { backgroundColor: "#b2f2bb" }),
      image(0, 800, 560, { opacity: 50 }),
      image(1, 100, 100, { angle: 0.5 }),
      image(2, 1500, 80, {
        scale: [-1, 1],
        crop: {
          x: 400,
          y: 300,
          width: 800,
          height: 600,
          naturalWidth: 1600,
          naturalHeight: 1200,
        },
      }),
      shape("ellipse", "ellipse", 1600, 1000, { opacity: 60 }),
      shape("diamond", "diamond", 700, 100, { angle: 0.3 }),
      text("text", 760, 1000, "Smooth zoom"),
      text("text2", 60, 700, "At the edge"),
      {
        type: "frame",
        id: "frame",
        x: 150,
        y: 950,
        width: 400,
        height: 300,
        name: "Frame",
      },
      image(3, 350, 1050, { frameId: "frame" }),
      shape("rectangle", "top", 1100, 800, {
        opacity: 70,
        backgroundColor: "#ffec99",
      }),
      shape("line", "line", 1250, 350, {
        backgroundColor: "transparent",
        points: [
          [0, 0],
          [260, 180],
        ],
      }),
    ],
    null,
  );
  window.h.app.api.addFiles(files);
  window.h.app.api.updateScene({ elements });
};

/** @param view `zoom` around the middle of the scene and `state` */
const setView = async (page, { zoom, x = 1000, y = 700, ...state }) => {
  await page.evaluate(
    ({ zoom, x, y, state }) => {
      const { width, height } = window.h.state;
      window.h.app.setState({
        zoom: { value: zoom },
        scrollX: width / 2 / zoom - x,
        scrollY: height / 2 / zoom - y,
        ...state,
      });
    },
    { zoom, x, y, state },
  );
  // for a change of the look alone, which `waitForView` does not see
  await nextFrames(page);
  if (!(await waitForView(page, { zoom, x, y }))) {
    console.warn(`the canvas did not come to zoom ${zoom} at ${x}, ${y}`);
  }
};

/**
 * Until the scene canvas shows the view. The editor moves it in a frame after
 * React's effects, which can be later than the two of `nextFrames`. Returns
 * false when the view does not come within a second. The picture then shows
 * whether that is a fault.
 */
const waitForView = (page, { zoom, x, y }) =>
  page.evaluate(
    async ({ zoom, x, y, limit }) => {
      const { app, state } = window.h;
      const { width, height } = state;
      const isShown = () => {
        // a build at `--base` can lack it
        if (!app.canvasLayers) {
          return true;
        }
        const { drawn } = app.canvasLayers;
        if (!drawn) {
          return false;
        }
        // where the last drawing has the scene, and where CSS moved it to
        const shown = new DOMMatrix(app.canvas.style.transform).multiply(
          new DOMMatrix([...drawn.matrix]),
        );
        const middle = shown.transformPoint({ x, y });
        // the editor rounds the scroll to whole device pixels
        return (
          Math.abs(middle.x - width / 2) < 0.5 &&
          Math.abs(middle.y - height / 2) < 0.5 &&
          Math.abs(Math.hypot(shown.a, shown.b) / zoom - 1) < 0.001
        );
      };
      const end = performance.now() + limit;
      while (!isShown() && performance.now() < end) {
        await new Promise(requestAnimationFrame);
      }
      return isShown();
    },
    { zoom, x, y, limit: 1000 },
  );

const nextFrames = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      ),
  );

/** until every element is sharp, and the overview is made */
const settle = async (page) => {
  await page.waitForFunction(
    () =>
      !window.h.state.shouldCacheIgnoreZoom &&
      // a build at `--base` can lack it
      !window.h.app.zoomRedraw?.pending.size,
  );
  await sleep(450);
};

const takePicture = async (page, name) => {
  const buffer = await page.screenshot();
  if (args.out) {
    fs.mkdirSync(args.out, { recursive: true });
    fs.writeFileSync(path.join(args.out, `${name}.png`), buffer);
  }
  return `data:image/png;base64,${buffer.toString("base64")}`;
};

/**
 * `max`: the largest difference of a pixel, 0-255. `blocks`: the share of
 * blocks of `size` x `size` pixels whose mean differs by more than 12, in
 * percent. A moved picture is softer, so its pixels differ but its blocks do
 * not.
 */
const compare = (page, a, b, size = 8) =>
  page.evaluate(
    async ([SIZE, ...sources]) => {
      const [first, second] = await Promise.all(
        sources.map(async (source) => {
          const image = new Image();
          image.src = source;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const context = canvas.getContext("2d");
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height);
        }),
      );
      const { width, height } = first;
      let max = 0;
      let different = 0;
      let blocks = 0;
      for (let top = 0; top + SIZE <= height; top += SIZE) {
        for (let left = 0; left + SIZE <= width; left += SIZE) {
          const sums = [0, 0, 0];
          for (let y = top; y < top + SIZE; y++) {
            for (let x = left; x < left + SIZE; x++) {
              for (let channel = 0; channel < 3; channel++) {
                const index = (y * width + x) * 4 + channel;
                const difference = first.data[index] - second.data[index];
                sums[channel] += difference;
                max = Math.max(max, Math.abs(difference));
              }
            }
          }
          blocks++;
          if (sums.some((sum) => Math.abs(sum) / SIZE ** 2 > 12)) {
            different++;
          }
        }
      }
      return { max, blocks: (different / blocks) * 100 };
    },
    [size, a, b],
  );

const openEditor = async (
  browser,
  url,
  { userAgent, hasWorkers = true } = {},
) => {
  const context = await browser.newContext({
    viewport: VIEW,
    deviceScaleFactor: SCALE,
    userAgent,
  });
  const page = await context.newPage();
  if (!hasWorkers) {
    await page.addInitScript(() => {
      window.Worker = class {
        constructor() {
          throw new Error("no workers");
        }
      };
    });
  }
  page.on("pageerror", (error) => fail(`page error: ${error.message}`));
  await page.goto(url);
  await page.waitForFunction(
    () => window.h?.app?.api && !window.h.state.isLoading,
  );
  // only the canvases
  await page.addStyleTag({
    content: `.excalidraw > :not(.excalidraw__canvas-wrapper):not(canvas):not(.excalidraw-textEditorContainer), .layer-ui__wrapper, .frame-name, vite-plugin-checker-error-overlay { display: none !important; }`,
  });
  await page.evaluate(createScene, ROOT);
  await page.waitForFunction(() => window.h.app.imageCache.size === 4);
  await setView(page, { zoom: 0.4 });
  await settle(page);
  return page;
};

let failures = 0;
const fail = (message) => {
  failures++;
  console.error(`FAIL ${message}`);
};
const check = (name, isOk, details) => {
  if (isOk) {
    console.info(`ok   ${name} ${details}`);
  } else {
    fail(`${name} ${details}`);
  }
};

const getFreePort = () =>
  new Promise((resolve) => {
    const server = net.createServer().listen(0, () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });

/** Chromium scales the original image as the workers do. Firefox does not, so
 * there only the blocks can be compared. */
const isSettled = ({ max, blocks }) => (isFirefox ? blocks < 0.5 : max <= 15);
const describeSettled = ({ max, blocks }) =>
  `largest difference ${max}, ${blocks.toFixed(2)}% of the blocks differ`;

const NO_TURN = {
  viewpointFlip: { horizontal: false, vertical: false },
  viewpointRotation: 0,
};
const LOOKS = {
  light: { theme: "light", viewBackgroundColor: "#ffffff" },
  dark: { theme: "dark", viewBackgroundColor: "#ffffff" },
  transparent: { theme: "light", viewBackgroundColor: "transparent" },
  grid: { theme: "light", gridModeEnabled: true },
  flipped: { viewpointFlip: { horizontal: true, vertical: false } },
  turned: { viewpointRotation: 0.4 },
  "slightly turned": { viewpointRotation: 0.08 },
};
const DEFAULT_LOOK = {
  ...LOOKS.light,
  ...NO_TURN,
  gridModeEnabled: false,
  shouldCacheIgnoreZoom: false,
};

const port = await getFreePort();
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
const browser = await (isFirefox ? firefox : chromium).launch({
  executablePath: isFirefox
    ? process.env.FIREFOX_PATH
    : process.env.CHROMIUM_PATH,
});
try {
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
  const page = await openEditor(browser, url);
  const reference = await openEditor(browser, args.base ?? url, {
    hasWorkers: false,
  });

  for (const [look, state] of Object.entries(LOOKS)) {
    const settings = { ...DEFAULT_LOOK, ...state };
    for (const [from, to, x, y] of [
      [0.8, 1.5, 1000, 700],
      [1.2, 0.35, 1000, 700],
      [1, 0.6, 1100, 640],
    ]) {
      const name = `${look} ${from}-${to}`;
      await setView(page, { zoom: from, ...settings });
      await settle(page);
      await setView(page, { zoom: to, x, y, shouldCacheIgnoreZoom: true });
      const moved = await takePicture(page, `${name} moved`);
      const isMoved = await page
        .locator("canvas.static")
        .evaluate((canvas) => canvas.style.transform !== "");
      // the same view with a real draw
      await page.evaluate(() =>
        window.h.app.imagePlaceholderUpdateEmitter.trigger("frame"),
      );
      await nextFrames(page);
      const redrawn = await takePicture(page, `${name} redrawn`);
      const middle = await compare(page, moved, redrawn);
      check(
        `${name}: moved like a full redraw`,
        isMoved && middle.blocks < 0.5,
        `${middle.blocks.toFixed(2)}% of the blocks differ`,
      );

      await Promise.all([
        setView(page, { zoom: to, x, y, shouldCacheIgnoreZoom: false }),
        setView(reference, { zoom: to, x, y, ...settings }),
      ]);
      await Promise.all([settle(page), settle(reference)]);
      const settled = await compare(
        page,
        await takePicture(page, `${name} settled`),
        await takePicture(reference, `${name} reference`),
      );
      check(
        `${name}: settled like an editor that never moved`,
        isSettled(settled),
        describeSettled(settled),
      );
    }
  }

  // the background color and the dots are CSS, which the page around the editor
  // can change
  const dotted = { zoom: 0.8, x: 1000, y: 700, ...DEFAULT_LOOK };
  await setView(page, { ...dotted, viewBackgroundColor: "#ffe3e3" });
  await settle(page);
  const plain = await takePicture(page, "dots");
  for (const [name, change] of [
    [
      "a page from right to left",
      (dir) => page.evaluate((value) => (document.dir = value), dir),
    ],
    ["forced colors", (forcedColors) => page.emulateMedia({ forcedColors })],
  ]) {
    const [on, off] =
      name === "forced colors" ? ["active", "none"] : ["rtl", "ltr"];
    await change(on);
    await nextFrames(page);
    const changed = await compare(
      page,
      plain,
      await takePicture(page, `dots with ${name}`),
    );
    check(
      `${name}: the same background and dots`,
      changed.max === 0,
      `largest difference ${changed.max}`,
    );
    await change(off);
    await nextFrames(page);
  }

  const hasNoWorkers = (editor) =>
    editor.evaluate(
      () => window.h.app.zoomRedraw?.reducedImages?.workersFailed !== false,
    );
  check(
    "only the reference draws the original images",
    (await hasNoWorkers(reference)) && !(await hasNoWorkers(page)),
    "",
  );

  await page.evaluate(() => {
    window.draws = [];
    const context = window.h.app.canvas.getContext("2d");
    const clearRect = context.clearRect;
    context.clearRect = function (...args) {
      window.draws.push(window.h.state.shouldCacheIgnoreZoom);
      return clearRect.apply(this, args);
    };
  });
  await page.mouse.move(VIEW.width / 2, VIEW.height / 2);
  for (const look of ["light", "slightly turned"]) {
    await setView(page, { zoom: 1, ...DEFAULT_LOOK, ...LOOKS[look] });
    await settle(page);
    await page.evaluate(() => {
      window.draws = [];
    });
    await page.keyboard.down("Control");
    for (let step = 0; step < 20; step++) {
      await page.mouse.wheel(0, step < 10 ? 20 : -20);
      await sleep(16);
    }
    await page.keyboard.up("Control");
    await settle(page);
    const draws = await page.evaluate(() => window.draws);
    check(
      `${look}: wheel zoom of 20 steps: scene drawn only at the end`,
      draws.length > 0 && !draws.includes(true),
      `${draws.filter(Boolean).length} draws during the zoom, ${
        draws.filter((isZooming) => !isZooming).length
      } after it`,
    );
  }

  // The selection and the text editor are not on the scene canvas, so they must
  // move with it.
  const select = () =>
    page.evaluate(() =>
      window.h.app.setState({
        selectedElementIds: { image0: true, below: true },
      }),
    );
  for (const [name, y, prepare, look] of [
    ["with a selection", 700, select],
    [
      "with a selection in a slightly turned view",
      700,
      select,
      LOOKS["slightly turned"],
    ],
    [
      "with an open text editor",
      1025,
      async () => {
        await page.mouse.dblclick(VIEW.width / 2 - 75, VIEW.height / 2);
        await page.waitForSelector("textarea.excalidraw-wysiwyg");
      },
    ],
  ]) {
    await setView(page, { zoom: 1, y, ...DEFAULT_LOOK, ...look });
    await prepare();
    await settle(page);
    await page.evaluate(() => {
      window.draws = [];
      const { app } = window.h;
      for (let step = 0; step < 10; step++) {
        app.viewport.panBy({ x: -12, y: 7 }, { isPanStep: true });
      }
      // the pan must not end while the pictures are taken
      clearTimeout(app.canvasLayers.panEndTimer.id);
      return new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    });
    // a slow frame can take longer than the two above
    await page
      .waitForFunction(
        () => document.querySelector("canvas.static").style.transform !== "",
        null,
        { timeout: 2000 },
      )
      .catch(() => {});
    const panDraws = await page.evaluate(() => window.draws.length);
    const isMoved = await page
      .locator("canvas.static")
      .evaluate((canvas) => canvas.style.transform !== "");
    const moved = await takePicture(page, `pan ${name} moved`);
    await page.evaluate(() =>
      window.h.app.imagePlaceholderUpdateEmitter.trigger("frame"),
    );
    await nextFrames(page);
    const { blocks } = await compare(
      page,
      moved,
      await takePicture(page, `pan ${name} redrawn`),
    );
    check(
      `pan ${name}: moved like a full redraw`,
      isMoved && panDraws === 0 && blocks < 0.5,
      `${panDraws} draws, ${blocks.toFixed(2)}% of the blocks differ`,
    );
    await page.keyboard.press("Escape");
    await page.evaluate(() => {
      window.h.app.viewport.panBy({ x: 1, y: 0 }, { isPanStep: true });
      window.h.app.setState({ selectedElementIds: {} });
    });
    await settle(page);
  }

  // Moves with no overview at all. The scene is drawn now and then, with more
  // than the view shows, so that no step has a blank edge.
  await page.evaluate(() => {
    const { overview } = window.h.app.canvasLayers.mounted;
    overview.clear();
    overview.build = () => {};
  });
  for (const look of ["light", "flipped", "turned", "slightly turned"]) {
    const settings = { ...DEFAULT_LOOK, ...LOOKS[look] };
    for (const [name, isZoom, getView] of [
      [
        "zoom out",
        true,
        (step) => ({ zoom: 1.08 * 0.35 ** (step / 12), x: 1000, y: 700 }),
      ],
      [
        "pan",
        false,
        (step) => ({ zoom: 0.8, x: 1000 + step * 25, y: 700 - step * 15 }),
      ],
    ]) {
      await setView(page, { ...settings, ...getView(0) });
      await settle(page);
      let worst = 0;
      let movedSteps = 0;
      for (let step = 1; step <= 12; step++) {
        const view = getView(step);
        if (!isZoom) {
          await page.evaluate(() => {
            const { canvasLayers } = window.h.app;
            canvasLayers.addPanStep();
            // the pan must not end while the picture is taken
            clearTimeout(canvasLayers.panEndTimer.id);
          });
        }
        await setView(page, { ...view, shouldCacheIgnoreZoom: isZoom });
        movedSteps += await page
          .locator("canvas.static")
          .evaluate((canvas) => (canvas.style.transform ? 1 : 0));
        const picture = await takePicture(page, `${look} ${name} ${step}`);
        await setView(reference, { ...settings, ...view });
        await settle(reference);
        const { blocks } = await compare(
          page,
          picture,
          await takePicture(reference, `${look} ${name} ${step} reference`),
          // a softer line changes small blocks, a blank edge also large ones
          32,
        );
        worst = Math.max(worst, blocks);
      }
      check(
        `${look}: ${name} without an overview has no blank edges`,
        movedSteps === 12 && worst < 0.1,
        `at most ${worst.toFixed(2)}% of the blocks differ`,
      );
      await page.evaluate(() => {
        window.h.app.canvasLayers.clearPanEndTimer();
      });
    }
  }
  await page.evaluate(() => {
    delete window.h.app.canvasLayers.mounted.overview.build;
  });

  // Zooms out with an overview that is out of date, or too small for the view.
  for (const [name, from, to, change] of [
    ["straight after an edit", 1.2, 0.35, () => ({ x: 1110 })],
    ["on a very large board", 1, 0.1, () => ({ x: 30_000 })],
  ]) {
    await setView(page, { zoom: from, ...DEFAULT_LOOK });
    await settle(page);
    await page.evaluate((update) => {
      const { api } = window.h.app;
      const elements = api.getSceneElements();
      api.updateScene({
        elements: elements.map((element) =>
          element.id === "top"
            ? { ...element, ...update, version: element.version + 1 }
            : element,
        ),
      });
    }, change());
    if (to === 0.1) {
      await settle(page);
    }
    for (let step = 1; step <= 25; step++) {
      await setView(page, {
        zoom: from * (to / from) ** (step / 25),
        shouldCacheIgnoreZoom: true,
      });
    }
    const moved = await takePicture(page, `${name} moved`);
    await page.evaluate(() =>
      window.h.app.imagePlaceholderUpdateEmitter.trigger("frame"),
    );
    await nextFrames(page);
    const { blocks } = await compare(
      page,
      moved,
      await takePicture(page, `${name} redrawn`),
    );
    check(
      `zoom out ${name}: no blank edges`,
      blocks < 0.5,
      `${blocks.toFixed(2)}% of the blocks differ`,
    );
  }

  const other = await openEditor(browser, url, {
    userAgent: isFirefox
      ? undefined
      : "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  });
  for (const [look, zoom] of [
    ["light", 0.9],
    ["slightly turned", 0.5],
  ]) {
    const view = { zoom, ...DEFAULT_LOOK, ...LOOKS[look] };
    await Promise.all([setView(other, view), setView(reference, view)]);
    await Promise.all([settle(other), settle(reference)]);
    const settled = await compare(
      page,
      await takePicture(other, `other ${look}`),
      await takePicture(reference, `other ${look} reference`),
    );
    check(
      `other browsers, ${look}: settled like an editor that never moved`,
      isSettled(settled),
      describeSettled(settled),
    );
  }
  const workers = await other.evaluate(() => {
    const { checks, workersFailed } = window.h.app.zoomRedraw.reducedImages;
    return { isChecked: checks === undefined, workersFailed };
  });
  check(
    "other browsers: a worker turned the test photo upright",
    workers.isChecked && !workers.workersFailed,
    JSON.stringify(workers),
  );
} finally {
  await browser.close();
  server.kill();
}
process.exitCode = failures ? 1 : 0;
