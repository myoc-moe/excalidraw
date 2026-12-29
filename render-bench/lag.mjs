#!/usr/bin/env node
/**
 * How many frames pass from an input event until the scene on the screen shows
 * it: 0 when the frame that comes right after the event has it.
 *
 *   node render-bench/lag.mjs [renderer]
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), "dist");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
};
const server = http.createServer((request, response) => {
  const name = new URL(request.url, "http://x").pathname;
  const file = path.join(dist, name === "/" ? "index.html" : name);
  if (!fs.existsSync(file)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
  });
  fs.createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await chromium.launch({
  ...(fs.existsSync("/opt/pw-browsers/chromium") && {
    executablePath: "/opt/pw-browsers/chromium",
  }),
  args: ["--enable-unsafe-swiftshader"],
});
try {
  const page = await browser.newPage({ viewport: { width: 590, height: 410 } });
  page.on("pageerror", (error) => console.log("page error:", error.message));
  await page.addInitScript(() => {
    const { prototype } = WebGL2RenderingContext;
    prototype.drawArraysInstanced = () => {};
    prototype.drawArrays = () => {};
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.bench?.backends.length);
  const id = process.argv[2] ?? "webgl";
  await page.evaluate(
    (id) =>
      window.bench.openByHand(
        "350",
        window.bench.backends.find(
          (backend) => (backend.id ?? "canvas") === id,
        ),
      ),
    id,
  );
  await page.waitForTimeout(3000);
  await page.evaluate(() => {
    const app = window.bench.getApp();
    // the view that the canvas shows, set in the effect that draws
    const { canvasLayers } = app;
    const show = (scene) => {
      window.shown = [scene.appState.scrollX, scene.appState.zoom.value].join();
      window.shownElements = scene.layers.content;
    };
    if (canvasLayers.backend) {
      const { backend } = canvasLayers;
      const render = backend.render.bind(backend);
      backend.render = (scene) => {
        show(scene);
        render(scene);
      };
    } else {
      const update = canvasLayers.update.bind(canvasLayers);
      canvasLayers.update = (scene) => {
        show(scene);
        return update(scene);
      };
    }
    window.lags = [];
    let waiting = null;
    const onInput = () => {
      waiting ??= {
        shown: window.shown + window.shownElements,
        frames: 0,
      };
    };
    for (const type of ["pointermove", "wheel"]) {
      window.addEventListener(type, onInput, { capture: true, passive: true });
    }
    // the last thing before the browser paints
    const observer = new ResizeObserver(() => {
      if (waiting) {
        if (window.shown + window.shownElements !== waiting.shown) {
          window.lags.push(waiting.frames);
          waiting = null;
        } else if (++waiting.frames > 5) {
          // the event moved nothing
          waiting = null;
        }
      }
    });
    const probe = document.body.appendChild(document.createElement("div"));
    probe.style.cssText = "position:fixed;left:0;top:0;height:1px";
    observer.observe(probe);
    let width = 1;
    const tick = () => {
      width = width === 1 ? 2 : 1;
      probe.style.width = `${width}px`;
      requestAnimationFrame(tick);
    };
    tick();
  });
  const report = async (name) => {
    const lags = await page.evaluate(() => window.lags.splice(0));
    const mean = lags.reduce((sum, lag) => sum + lag, 0) / lags.length;
    console.log(
      `${id}, ${name}: ${mean.toFixed(2)} frames late (${lags.length} events)`,
    );
  };
  await page.mouse.move(300, 200);
  await page.waitForTimeout(200);
  await page.evaluate(() => window.lags.splice(0));
  await page.keyboard.press("h");
  await page.mouse.down();
  for (let i = 0; i < 60; i++) {
    await page.mouse.move(300 - i * 2, 200);
    await page.waitForTimeout(23);
  }
  await page.mouse.up();
  await report("pan with the hand");
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(12, 9);
    await page.waitForTimeout(37);
  }
  await report("pan with the wheel");
  await page.keyboard.down("Control");
  for (let i = 0; i < 40; i++) {
    await page.mouse.wheel(0, i < 20 ? -4 : 4);
    await page.waitForTimeout(37);
  }
  await page.keyboard.up("Control");
  await report("zoom with a trackpad");
  await page.waitForTimeout(500);
  await page.keyboard.press("v");
  const spot = await page.evaluate(() => {
    const app = window.bench.getApp();
    const { scrollX, scrollY, zoom } = app.state;
    const element = app.visibleElements.find((element) => {
      const x = (element.x + element.width / 2 + scrollX) * zoom.value;
      const y = (element.y + element.height / 2 + scrollY) * zoom.value;
      return (
        element.type === "image" && x > 150 && x < 400 && y > 100 && y < 300
      );
    });
    return {
      x: (element.x + element.width / 2 + scrollX) * zoom.value,
      y: (element.y + element.height / 2 + scrollY) * zoom.value,
    };
  });
  await page.mouse.move(spot.x, spot.y);
  await page.mouse.down();
  for (let i = 0; i < 50; i++) {
    await page.mouse.move(spot.x + i * 2, spot.y);
    await page.waitForTimeout(23);
  }
  await page.mouse.up();
  await report("drag an image");
} finally {
  await browser.close();
  server.close();
}
