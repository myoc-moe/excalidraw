#!/usr/bin/env node
/** A zoom into an image while the worker makes the copy of it for later, on a
 * device where that takes long. The image has to get sharp after it. */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.resolve(process.argv[2] ?? path.join(here, "dist"));
const types = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
};
const server = http.createServer((request, response) => {
  const name = new URL(request.url, "http://x").pathname;
  const file = path.join(dist, name === "/" ? "index.html" : name);
  if (!file.startsWith(dist) || !fs.existsSync(file)) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    "content-type": types[path.extname(file)] ?? "application/octet-stream",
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
  const page = await browser.newPage({
    viewport: { width: 900, height: 600 },
  });
  page.on("pageerror", (error) => console.log("page error:", error.message));
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction(() => window.bench?.backends.length);
  const result = await page.evaluate(async () => {
    const { bench } = window;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    await bench.openByHand(
      "350",
      bench.backends.find(({ id }) => id === "webgl"),
    );
    const app = bench.getApp();
    const { images } = app.canvasLayers.backend;
    const { workers } = images;
    let id = null;
    const { prepare } = workers;
    workers.prepare = function (job) {
      const before = new Set(this.busy.keys());
      prepare.call(this, job);
      const worker = [...this.busy.keys()].find((other) => !before.has(other));
      const { onmessage } = worker;
      worker.onmessage = (event) => {
        worker.onmessage = onmessage;
        setTimeout(() => worker.onmessage(event), 1500);
      };
      id = job.id;
    };
    for (let i = 0; i < 400 && !id; i++) {
      await sleep(25);
    }
    const element = app.scene
      .getNonDeletedElements()
      .find(({ fileId }) => fileId === id);
    app.setState({
      zoom: { value: 1 },
      scrollX: app.state.width / 2 - element.x - element.width / 2,
      scrollY: app.state.height / 2 - element.y - element.height / 2,
    });
    await sleep(5000);
    const { need, current } = images.get(id);
    return { id, need: Math.round(need), has: current?.size };
  });
  const isSharp = result.has >= result.need * 0.9;
  console.log(isSharp ? "ok" : "FAIL", JSON.stringify(result));
  process.exitCode = isSharp ? 0 : 1;
} finally {
  await browser.close();
  server.close();
}
