#!/usr/bin/env node
/**
 * Runs the test page in Chromium, and writes the report and the pictures.
 *
 *   npx vite build --config render-bench/vite.config.mts
 *   node render-bench/run.mjs [--board 350] [--speed 1] [--only 0,1]
 *     [--out dir] [--width 1180 --height 820 --dpr 2]
 *
 * With no graphics chip, the numbers are those of a software renderer.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { chromium } from "playwright";

const { values: args } = parseArgs({
  options: {
    board: { type: "string", default: "350" },
    speed: { type: "string", default: "1" },
    /** 2: as the button for the full comparison */
    rounds: { type: "string", default: "1" },
    /** places in the list of renderers, the last one is Canvas 2D */
    only: { type: "string" },
    out: { type: "string", default: "render-bench/out" },
    width: { type: "string", default: "1180" },
    height: { type: "string", default: "820" },
    dpr: { type: "string", default: "1" },
    /** WebGPU in software can only copy a canvas in a browser with a window:
     * `xvfb-run -a node render-bench/run.mjs --window` */
    /** `feel`: only the wheel and the trackpad */
    shrink: { type: "string", default: "1" },
    part: { type: "string", default: "" },
    /** seconds of rest before each gesture of the feel test, as a person who
     * looks at the board */
    pause: { type: "string", default: "0" },
    window: { type: "boolean", default: false },
    /** WebGL draws nothing: else the software renderer takes the processor that
     * the workers need, and nothing gets sharp in time */
    nodraw: { type: "boolean", default: false },
    /** the limits that the editor has on an iPad, not its speed */
    ipad: { type: "boolean", default: false },
    /** the same for an Android tablet */
    android: { type: "boolean", default: false },
    /** how many times slower the main thread is */
    throttle: { type: "string", default: "1" },
  },
});
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), "dist");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
};
const server = http.createServer((request, response) => {
  const name = new URL(request.url, "http://x").pathname;
  const file = path.join(dist, name === "/" ? "index.html" : name);
  if (!file.startsWith(dist) || !fs.existsSync(file)) {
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
  // the browser of a cloud session, if it is there
  ...(fs.existsSync("/opt/pw-browsers/chromium") && {
    executablePath: "/opt/pw-browsers/chromium",
  }),
  headless: !args.window,
  args: [
    ...(args.window
      ? [
          "--use-angle=swiftshader",
          "--ignore-gpu-blocklist",
          "--enable-features=Vulkan",
          "--use-vulkan=swiftshader",
        ]
      : []),
    "--enable-unsafe-webgpu",
    "--use-webgpu-adapter=swiftshader",
    "--enable-unsafe-swiftshader",
    "--js-flags=--expose-gc",
  ],
});
try {
  const page = await browser.newPage({
    viewport: { width: Number(args.width), height: Number(args.height) },
    deviceScaleFactor: Number(args.dpr),
    ...(args.ipad && {
      deviceScaleFactor: 2,
      hasTouch: true,
      userAgent:
        "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1.1 Mobile/15E148 Safari/604.1",
    }),
    ...(args.android && {
      hasTouch: true,
      userAgent:
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36",
    }),
  });
  if (Number(args.throttle) > 1) {
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setCPUThrottlingRate", {
      rate: Number(args.throttle),
    });
  }
  page.on("pageerror", (error) => console.log("page error:", error.message));
  page.on("console", (message) => {
    if (["error", "warning"].includes(message.type())) {
      console.log(message.type(), message.text().slice(0, 300));
    }
  });
  if (args.nodraw) {
    await page.addInitScript(() => {
      const { prototype } = WebGL2RenderingContext;
      prototype.drawArraysInstanced = () => {};
      prototype.drawArrays = () => {};
    });
  }
  const { port } = server.address();
  await page.goto(
    `http://127.0.0.1:${port}/?speed=${args.speed}&part=${args.part}&shrink=${args.shrink}&pause=${args.pause}`,
  );
  await page.waitForFunction(() => window.bench?.backends.length);
  await page.evaluate(
    ([board, only, rounds]) => {
      const { run, backends } = window.bench;
      run(
        board,
        only ? only.split(",").map((i) => backends[i]) : backends,
        Number(rounds),
      );
    },
    [args.board, args.only, args.rounds],
  );
  await page.waitForFunction(() => window.benchDone, null, {
    timeout: 20 * 60_000,
    polling: 500,
  });
  await page.waitForTimeout(300);
  fs.mkdirSync(args.out, { recursive: true });
  const report = await page.evaluate(() => window.bench.report);
  console.log(report);
  const error = await page
    .$eval("pre.warning", (e) => e.textContent)
    .catch(() => null);
  if (error) {
    console.log("FAILED", error);
  }
  fs.writeFileSync(path.join(args.out, `report-${args.board}.md`), report);
  const pictures = await page.$$eval(".shots img", (images) =>
    Promise.all(
      images.map(async (image) => {
        const blob = await (await fetch(image.src)).blob();
        return new Promise((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(",")[1]);
          reader.readAsDataURL(blob);
        });
      }),
    ),
  );
  pictures.forEach((data, index) =>
    fs.writeFileSync(
      path.join(
        args.out,
        `${args.board}-${Math.floor(index / 3)}-${
          ["old", "new", "diff"][index % 3]
        }.png`,
      ),
      Buffer.from(data, "base64"),
    ),
  );
} finally {
  await browser.close();
  server.close();
}
