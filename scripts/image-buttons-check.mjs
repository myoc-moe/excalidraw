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
 * - all corners of each button are on its image, also on a rotated one
 * - a pinch, a pan and a drag that start on a button do not run it, and do not
 *   move or select the image (the pinch only in Chromium)
 * - a tap also works when the finger stays on the button, or another touch had
 *   no end (only in Chromium)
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
    const { app } = window.h;
    const name = button.getAttribute("aria-label");
    const image = app.scene.getElement(
      name === "Load Large GIF" ? "image5" : name.replace(/\D+/, "image"),
    );
    const { scrollX, scrollY, zoom, width, height } = app.state;
    const { viewpointRotation, viewpointFlip } = app.state;
    /** back to the scene: the view turns and flips around its middle */
    const isOnImage = ([clientX, clientY]) => {
      let x = clientX - width / 2;
      let y = clientY - height / 2;
      const turn = (angle) => {
        const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
        [x, y] = [x * cos - y * sin, x * sin + y * cos];
      };
      x *= viewpointFlip.horizontal ? -1 : 1;
      y *= viewpointFlip.vertical ? -1 : 1;
      turn(-viewpointRotation);
      x = (x + width / 2) / zoom.value - scrollX - image.x - image.width / 2;
      y = (y + height / 2) / zoom.value - scrollY - image.y - image.height / 2;
      turn(-image.angle);
      return (
        Math.abs(x) <= image.width / 2 + 1 &&
        Math.abs(y) <= image.height / 2 + 1
      );
    };
    return {
      isOnImage: points.every(isOnImage),
      name,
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
      if (!button.isOnImage) {
        faults.push(`${name}: ${button.name} is beside its image`);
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

  // gestures that start on a button
  const start = async () => {
    await page.evaluate(() => {
      window.clicked = [];
      window.h.app.setState({
        scrollX: 0,
        scrollY: 0,
        zoom: { value: 1 },
        selectedElementIds: {},
      });
    });
    await sleep(200);
    const box = await page
      .locator('[aria-label="Download file6"]')
      .boundingBox();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  };
  const look = () =>
    page.evaluate(() => {
      const { app } = window.h;
      const { x, y } = app.scene.getElement("image6");
      return {
        clicked: String(window.clicked),
        image: `${x}, ${y}`,
        selected: Object.keys(app.state.selectedElementIds).length,
        zoom: app.state.zoom.value,
        scrollX: app.state.scrollX,
        menu: Boolean(app.state.contextMenu),
      };
    });
  const expectResult = async (name, expected) => {
    await sleep(300);
    const result = { ...(await look()) };
    const want = {
      clicked: "",
      image: "930, 150",
      selected: 0,
      menu: false,
      ...expected,
    };
    for (const [key, value] of Object.entries(want)) {
      if (
        typeof value === "function"
          ? !value(result[key])
          : result[key] !== value
      ) {
        faults.push(`${name}: ${key} is ${result[key]}`);
      }
    }
    console.info(name, JSON.stringify(result));
  };

  for (const [name, button, expected] of [
    ["drag", "left", { zoom: 1, scrollX: 0 }],
    ["drag with the middle button", "middle", { zoom: 1, scrollX: -120 }],
  ]) {
    const { x, y } = await start();
    await page.mouse.move(x, y);
    await page.mouse.down({ button });
    await page.mouse.move(x - 120, y, { steps: 6 });
    await page.mouse.up({ button });
    await expectResult(name, expected);
  }

  const doubleClick = await start();
  await page.mouse.dblclick(doubleClick.x, doubleClick.y);
  await expectResult("double click", { clicked: "file6,file6", zoom: 1 });

  if (args.browser === "chromium") {
    const session = await page.context().newCDPSession(page);
    const touch = (type, ...points) =>
      session.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: points.map(([x, y], id) => ({ x, y, id })),
      });
    // The second time, the finger stays on the button, as a browser can do it: the
    // canvas then gets no event of it. Before the last tap, the end of another
    // touch gets lost.
    for (const suffix of ["", ", the finger stays on the button"]) {
      if (suffix) {
        await page.evaluate(() => {
          Element.prototype.setPointerCapture = () => {};
        });
      }
      {
        const { x, y } = await start();
        await touch("touchStart", [x, y]);
        await touch("touchEnd");
        await expectResult(`tap${suffix}`, { clicked: "file6", zoom: 1 });
      }
      {
        const { x, y } = await start();
        await touch("touchStart", [x, y]);
        await touch("touchStart", [x, y], [x - 100, y]);
        for (let step = 1; step <= 9; step++) {
          await touch("touchMove", [x, y], [x - 100 - step * 20, y]);
        }
        await touch("touchEnd", [x, y]);
        await touch("touchEnd");
        await expectResult(`pinch${suffix}`, { zoom: (zoom) => zoom > 2 });
      }
      {
        const { x, y } = await start();
        await touch("touchStart", [x, y]);
        for (let step = 1; step <= 6; step++) {
          await touch("touchMove", [x - step * 20, y]);
          // longer than a press that opens the menu
          await sleep(120);
        }
        await touch("touchEnd");
        await expectResult(`drag with a finger${suffix}`, { zoom: 1 });
      }
    }
    {
      const { x, y } = await start();
      await touch("touchStart", [x, y]);
      await touch("touchMove", [x - 12, y]);
      await touch("touchEnd");
      await expectResult("tap that slides 12 px", {
        clicked: "file6",
        zoom: 1,
      });
    }
    {
      const { x, y } = await start();
      await page.evaluate(() => {
        document.querySelector("canvas.interactive").dispatchEvent(
          new PointerEvent("pointerdown", {
            bubbles: true,
            pointerId: 99,
            pointerType: "touch",
            isPrimary: true,
            clientX: 900,
            clientY: 700,
          }),
        );
      });
      await touch("touchStart", [x, y]);
      await touch("touchEnd");
      await expectResult("tap after a lost touch", {
        clicked: "file6",
        zoom: 1,
      });
    }
    {
      const { x, y } = await start();
      await page.evaluate(() => {
        for (const type of ["pointerup", "pointercancel", "click"]) {
          window.addEventListener(type, (e) => e.stopImmediatePropagation(), {
            capture: true,
          });
        }
      });
      await touch("touchStart", [x, y]);
      await touch("touchEnd");
      await expectResult("tap with only its touch end", {
        clicked: "file6",
        zoom: 1,
      });
    }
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
