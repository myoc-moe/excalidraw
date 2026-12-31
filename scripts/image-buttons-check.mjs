#!/usr/bin/env node

/**
 * Checks the buttons on images (`packages/excalidraw/components/ImageButtons.tsx`)
 * in Chromium or Firefox, with the demo app of this checkout:
 *
 * - the point in the middle of each button, and near each of its corners, hits
 *   that button: no other button, image, selection or trail is on top of it
 * - no button is under a toolbar, also when its image is behind one
 * - a click on a button runs its own action, also in a turned or flipped view
 * - the same with a finger, with the sidebar open, and in the view of a phone
 *
 *   yarn test:image-buttons [--browser firefox] [--out dir]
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
    // writes a picture of each view there
    out: { type: "string" },
  },
});
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const createScene = async (root) => {
  const { restoreElements } = await import(
    `/@fs${root}/packages/excalidraw/index.tsx`
  );
  const { app } = window.h;
  const files = [];
  const elements = [];
  // Stacked images whose corners are close to each other, a small one, a
  // rotated one, one alone, and a selected one.
  const boxes = [
    [80, 120, 420, 300, 0],
    [110, 150, 400, 280, 0],
    [140, 170, 360, 255, 0],
    [600, 140, 90, 90, 0],
    [620, 330, 260, 180, 0.4],
    [90, 470, 380, 200, 0],
    [930, 150, 220, 380, 0],
  ];
  for (const [index, [x, y, width, height, angle]] of boxes.entries()) {
    const canvas = document.createElement("canvas");
    canvas.width = 400;
    canvas.height = 300;
    const context = canvas.getContext("2d");
    context.fillStyle = `hsl(${index * 50} 60% 45%)`;
    context.fillRect(0, 0, 400, 300);
    files.push({
      id: `file${index}`,
      fileName: `${index}.png`,
      mimeType: "image/png",
      dataURL: canvas.toDataURL(),
      created: 1,
    });
    elements.push({
      type: "image",
      id: `image${index}`,
      fileId: `file${index}`,
      status: "saved",
      x,
      y,
      width,
      height,
      angle,
    });
  }
  app.api.addFiles(files);
  app.api.updateScene({
    elements: restoreElements(elements, null),
    appState: {
      scrollX: 0,
      scrollY: 0,
      zoom: { value: 1 },
      selectedElementIds: { image2: true },
    },
  });
  window.clicked = [];
  for (const { id } of files) {
    app.api.setDownloadOffer(id, {
      label: "6.2 MB",
      name: `Download ${id}`,
      onClick: (fileId) => window.clicked.push(fileId),
    });
  }
  // a large GIF: two buttons in one stack
  app.files.file5.mimeType = "image/gif";
  app.imageCache.set("file5", {
    ...app.imageCache.get("file5"),
    image: new Image(),
    mimeType: "image/gif",
    gifDecodeStatus: "deferred",
  });
  app.loadDeferredGif = (id) => window.clicked.push(`gif ${id}`);
  app.setState({});
};

const PHONE = { width: 390, height: 844 };
const VIEWS = {
  normal: {},
  turned: { viewpointRotation: Math.PI / 6 },
  flipped: { viewpointFlip: { horizontal: true, vertical: true } },
  "zoomed in": { zoom: { value: 1.7 }, scrollX: -60, scrollY: -60 },
  "zoomed out": { zoom: { value: 0.55 }, scrollX: 200, scrollY: 200 },
  sidebar: { openSidebar: { name: "default" }, scrollX: 150 },
  touch: { isTouch: true },
  phone: { size: PHONE, zoom: { value: 0.6 }, scrollX: -60, scrollY: 100 },
  landscape: { size: { width: 844, height: 390 }, zoom: { value: 0.6 } },
  // images behind the two rows of toolbars at the bottom
  "landscape, low": {
    size: { width: 844, height: 390 },
    zoom: { value: 0.6 },
    scrollX: -150,
    scrollY: 210,
  },
};

/** The buttons, and for each one what is on top at 5 of its points. */
const inspect = () =>
  [...document.querySelectorAll(".image-buttons__button")].map((button) => {
    const { left, top, right, bottom } = button.getBoundingClientRect();
    const points = [
      [(left + right) / 2, (top + bottom) / 2],
      [left + 5, top + 5],
      [right - 5, top + 5],
      [left + 5, bottom - 5],
      [right - 5, bottom - 5],
    ];
    const covering = points.flatMap(([x, y]) => {
      const onTop = document.elementFromPoint(x, y);
      return button.contains(onTop)
        ? []
        : [`${onTop?.tagName}.${onTop?.getAttribute("class")}`];
    });
    return {
      name: button.getAttribute("aria-label"),
      x: points[0][0],
      y: points[0][1],
      covering,
    };
  });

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
    env: { ...process.env, BROWSER: "none" },
  },
);

const faults = [];
let browser;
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
  browser = await (args.browser === "firefox" ? firefox : chromium).launch({
    executablePath:
      args.browser === "chromium" ? process.env.CHROMIUM_PATH : undefined,
  });
  const page = await browser.newPage({
    viewport: { width: 1280, height: 800 },
  });
  await page.goto(url);
  await page.waitForFunction(() => window.h?.app?.api);
  await page.evaluate(createScene, ROOT);

  for (const [name, { size, isTouch, ...appState }] of Object.entries(VIEWS)) {
    await page.setViewportSize(size ?? { width: 1280, height: 800 });
    await sleep(200);
    await page.evaluate((isTouchScreen) => {
      const { app } = window.h;
      app.editorInterface = { ...app.editorInterface, isTouchScreen };
    }, Boolean(isTouch || size));
    await page.evaluate(
      (view) =>
        window.h.app.setState({
          openSidebar: null,
          viewpointRotation: 0,
          viewpointFlip: { horizontal: false, vertical: false },
          scrollX: 0,
          scrollY: 0,
          zoom: { value: 1 },
          ...view,
        }),
      appState,
    );
    await sleep(500);
    const buttons = await page.evaluate(inspect);
    if (buttons.length < (size ? 1 : 5)) {
      faults.push(`${name}: only ${buttons.length} buttons`);
    }
    for (const button of buttons) {
      if (button.covering.length > 0) {
        faults.push(`${name}: ${button.name} is under ${button.covering}`);
      }
    }
    for (const { name: buttonName, x, y, covering } of buttons) {
      if (covering.length > 0) {
        continue;
      }
      await page.evaluate(() => (window.clicked = []));
      await page.mouse.click(x, y);
      const clicked = await page.evaluate(() => window.clicked);
      const expected =
        buttonName === "Load Large GIF" ? "gif file5" : buttonName.slice(9);
      if (String(clicked) !== expected) {
        faults.push(`${name}: a click on ${buttonName} gave "${clicked}"`);
      }
    }
    if (args.out) {
      fs.mkdirSync(args.out, { recursive: true });
      await page.screenshot({
        path: path.join(args.out, `${name.replace(/\W+/g, "-")}.png`),
      });
    }
    console.info(`${name}: ${buttons.length} buttons`);
  }

  // an image that reaches behind the toolbar at the top
  await page.setViewportSize({ width: 1280, height: 800 });
  await sleep(200);
  await page.evaluate(() => {
    const { app } = window.h;
    const toolbar = document
      .querySelector(".App-toolbar")
      .getBoundingClientRect();
    const image = app.scene.getElement("image6");
    app.setState({
      openSidebar: null,
      zoom: { value: 1 },
      scrollX: (toolbar.left + toolbar.right) / 2 - image.x - image.width + 30,
      scrollY: toolbar.bottom - image.y - image.height,
    });
  });
  await sleep(300);
  if (await page.$('[aria-label="Download file6"]')) {
    faults.push("a button shows behind the toolbar");
  }
} finally {
  await browser?.close();
  server.kill();
}

if (faults.length > 0) {
  console.error(faults.join("\n"));
  process.exit(1);
}
console.info("No button is covered.");
