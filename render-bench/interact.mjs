#!/usr/bin/env node
/** Edits the board with the mouse in the WebGL renderer, loses the context, and
 * takes pictures. A short check that the editor works, not a test. */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium, firefox } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "dist");
const out = path.join(here, "out");
fs.mkdirSync(out, { recursive: true });
/** Chromium, or Firefox with FIREFOX=1 */
const launch = () =>
  process.env.FIREFOX
    ? firefox.launch({
        ...(process.env.FIREFOX !== "1" && {
          executablePath: process.env.FIREFOX,
        }),
        firefoxUserPrefs: { "webgl.force-enabled": true },
      })
    : chromium.launch({
        ...(fs.existsSync("/opt/pw-browsers/chromium") && {
          executablePath: "/opt/pw-browsers/chromium",
        }),
        args: ["--enable-unsafe-swiftshader"],
      });

const server = http.createServer((request, response) => {
  const name = new URL(request.url, "http://x").pathname;
  const file = path.join(dist, name === "/" ? "index.html" : name);
  if (!fs.existsSync(file)) {
    response.writeHead(404).end();
    return;
  }
  const type = {
    ".html": "text/html",
    ".js": "text/javascript",
    ".css": "text/css",
    ".wasm": "application/wasm",
  };
  response.writeHead(200, {
    "content-type": type[path.extname(file)] ?? "application/octet-stream",
  });
  fs.createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const browser = await launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1180, height: 820 },
  });
  page.on("pageerror", (error) => console.log("page error:", error.message));
  page.on(
    "console",
    (m) =>
      m.type() === "error" &&
      !/404|unload/.test(m.text()) &&
      console.log("error", m.text().slice(0, 300)),
  );
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.bench?.backends.length);
  await page.evaluate(() =>
    window.bench.openByHand(
      "350",
      window.bench.backends.find(({ id }) => id === "webgl"),
    ),
  );
  const quiet = () =>
    page
      .waitForFunction(
        () => {
          const { backend } = window.bench.getApp().canvasLayers;
          return (
            !backend ||
            (!backend.getStats().pending && !backend.getStats().missing)
          );
        },
        null,
        { timeout: 30000, polling: 100 },
      )
      .then(() => page.waitForTimeout(400));
  // the frame meter in it is never the same twice
  await page.addStyleTag({ content: ".chip { display: none }" });
  const shot = async (name) => {
    await quiet();
    await page.screenshot({ path: path.join(out, `interact-${name}.png`) });
  };
  const state = () =>
    page.evaluate(() => {
      const app = window.bench.getApp();
      return {
        backend: !!app.canvasLayers.backend,
        ...app.canvasLayers.backend?.getStats(),
      };
    });
  // an image near the middle
  const target = await page.evaluate(() => {
    const app = window.bench.getApp();
    const { scrollX, scrollY, zoom } = app.state;
    const element = app.visibleElements.find(
      (e) =>
        e.type === "image" &&
        !e.angle &&
        !e.crop &&
        (e.x + scrollX) * zoom.value > 400 &&
        (e.y + scrollY) * zoom.value > 300,
    );
    return {
      id: element.id,
      x: (element.x + element.width / 2 + scrollX) * zoom.value,
      y: (element.y + element.height / 2 + scrollY) * zoom.value,
    };
  });
  await shot("0-open");
  await page.mouse.click(target.x, target.y);
  await page.mouse.move(target.x, target.y);
  await page.mouse.down();
  await page.mouse.move(target.x + 70, target.y + 60, { steps: 12 });
  await shot("1-drag");
  await page.mouse.up();
  await page.keyboard.press("p");
  await page.mouse.move(200, 200);
  await page.mouse.down();
  for (let i = 0; i < 40; i++) {
    await page.mouse.move(200 + i * 15, 300 + Math.sin(i / 4) * 90);
  }
  await page.mouse.up();
  await shot("2-stroke");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("e");
  await page.mouse.move(300, 200);
  await page.mouse.down();
  await page.mouse.move(700, 420, { steps: 10 });
  await shot("3-erasing");
  await page.mouse.up();
  await shot("4-erased");
  await page.keyboard.press("Control+z");
  await page.keyboard.press("h");
  await shot("5-undone");
  // larger textures than the view needs go after 5 s, which can draw once
  await page.waitForTimeout(8000);
  const before = await state();
  await page.waitForTimeout(5000);
  console.log("draws in 5 s at rest:", (await state()).draws - before.draws);

  // a context that is lost and comes back
  await page.evaluate(() => {
    const { canvas } = window.bench.getApp().canvasLayers.backend;
    window.lose = canvas
      .getContext("webgl2")
      .getExtension("WEBGL_lose_context");
    window.lose.loseContext();
  });
  await page.waitForTimeout(500);
  await page.evaluate(() => window.lose.restoreContext());
  await page.waitForTimeout(300);
  await shot("6-restored");
  await page.waitForTimeout(1500);
  const { missing, pending } = await state();
  console.log("after a loss that ends:", JSON.stringify({ missing, pending }));
  const same = fs
    .readFileSync(path.join(out, "interact-5-undone.png"))
    .equals(fs.readFileSync(path.join(out, "interact-6-restored.png")));
  console.log("same picture as before the loss:", same);

  // one that does not
  await page.evaluate(() => {
    const { canvas } = window.bench.getApp().canvasLayers.backend;
    canvas
      .getContext("webgl2")
      .getExtension("WEBGL_lose_context")
      .loseContext();
  });
  await page.waitForTimeout(6000);
  await shot("7-fallback");
  console.log(
    "after a loss that does not end, WebGL still on:",
    (await state()).backend,
  );
} finally {
  await browser.close();
  server.close();
}
