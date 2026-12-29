#!/usr/bin/env node
/**
 * A quick look at the work of the page in each step of a pan or a zoom, with no
 * graphics chip: a small view, so that the software renderer has little to do.
 *
 *   node render-bench/jank.mjs [renderer,...] [--board 350] [--cpu 4] [--seconds 5]
 *
 * Prints for each move: ms of the page for a step (median, slowest 5%, slowest
 * 1%, longest), how blurry the images in the view are on average (0: all
 * sharp), and the time until all is sharp after the end.
 */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { chromium, firefox } from "playwright";

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    board: { type: "string", default: "350" },
    cpu: { type: "string", default: "1" },
    seconds: { type: "string", default: "4" },
    extra: { type: "boolean", default: false },
  },
});
const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), "dist");
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".wasm": "application/wasm",
};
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
  response.writeHead(200, {
    "content-type": TYPES[path.extname(file)] ?? "application/octet-stream",
  });
  fs.createReadStream(file).pipe(response);
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

const run = async (id) => {
  const browser = await launch();
  const lines = [`== ${id}`];
  try {
    const page = await browser.newPage({
      viewport: { width: 590, height: 410 },
      deviceScaleFactor: 2,
      hasTouch: true,
      userAgent:
        "Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1.1 Mobile/15E148 Safari/604.1",
    });
    page.on("pageerror", (error) => lines.push(`page error: ${error.message}`));
    page.on("console", (message) => {
      if (message.type() === "error" && !/404|unload/.test(message.text())) {
        lines.push(`error: ${message.text().slice(0, 300)}`);
      }
    });
    // the software renderer would take all the time of the machine
    await page.addInitScript(() => {
      const { prototype } = WebGL2RenderingContext;
      prototype.drawArraysInstanced = () => {};
      prototype.drawArrays = () => {};
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => window.bench?.backends.length);
    if (Number(args.cpu) > 1) {
      const session = await page.context().newCDPSession(page);
      await session.send("Emulation.setCPUThrottlingRate", {
        rate: Number(args.cpu),
      });
    }
    await page.evaluate(
      ([board, id]) =>
        window.bench.openByHand(
          board,
          window.bench.backends.find(
            (backend) => (backend.id ?? "canvas") === id,
          ),
        ),
      [args.board, id],
    );
    await page.waitForTimeout(2500);
    const results = await page.evaluate(async (seconds) => {
      const { getApp, getBlur } = window.bench;
      const app = getApp();
      const { width, height } = app.state;
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const frame = () => new Promise(requestAnimationFrame);
      const set = (view, isZoom, isEnd) => {
        const scroll = {
          zoom: { value: view.zoom },
          scrollX: width / 2 / view.zoom - view.x,
          scrollY: height / 2 / view.zoom - view.y,
        };
        if (isEnd) {
          app.setState(scroll);
        } else if (isZoom) {
          app.viewport.translate(
            () => ({ ...scroll, shouldCacheIgnoreZoom: true }),
            { zoomPreConstrained: true },
          );
          app.resetShouldCacheIgnoreZoomDebounced({
            x: width / 2,
            y: height / 2,
          });
        } else {
          app.viewport.translate(() => scroll, { isPanStep: true });
        }
      };
      const measure = async (name, path, isZoom) => {
        set(path(0), false, true);
        await wait(2000);
        const before = getBlur();
        const works = [];
        let blur = 0;
        const channel = new MessageChannel();
        const start = await frame();
        while (true) {
          const time = await frame();
          const progress = (time - start) / seconds / 1000;
          if (progress >= 1) {
            break;
          }
          const begin = performance.now();
          set(path(progress), isZoom);
          await new Promise((resolve) => {
            channel.port1.onmessage = resolve;
            channel.port2.postMessage(0);
          });
          works.push(performance.now() - begin);
          blur += getBlur();
        }
        const stats = app.canvasLayers.backend?.getStats();
        const memory = stats
          ? `${Math.round(stats.textureBytes / 2 ** 20)} MB`
          : "";
        const end = performance.now();
        let sharp = end;
        while (performance.now() - end < 6000) {
          if (getBlur() > 0.02) {
            sharp = performance.now();
          } else if (performance.now() - sharp > 500) {
            break;
          }
          await wait(16);
        }
        works.sort((a, b) => a - b);
        const at = (share) =>
          works[Math.min(works.length - 1, Math.floor(works.length * share))];
        return [
          name.padEnd(12),
          `${works.length}`.padStart(4),
          ...[0.5, 0.95, 0.99, 1].map((share) =>
            at(share).toFixed(1).padStart(7),
          ),
          (blur / works.length).toFixed(3).padStart(8),
          `${Math.round(sharp - end)}`.padStart(6),
          memory,
          before > 0.02 ? `not sharp before: ${before.toFixed(3)}` : "",
        ].join(" ");
      };
      const pan = (zoom, speed) => (progress) => {
        const turn = (progress * seconds * speed) / zoom / 3000;
        return {
          zoom,
          x: 6000 + Math.sin(turn) * 3000,
          y: 4500 + Math.sin(turn * 0.73 + 0.5) * 2600,
        };
      };
      const zoomTo = (from, to) => (progress) => ({
        zoom: from * (to / from) ** Math.min(1, progress * 1.1),
        x: 4400,
        y: 3900,
      });
      return [
        "move         steps  median     95%     99% longest    blur  sharp",
        await measure("pan 25%", pan(0.25, 900)),
        await measure("pan 100%", pan(1, 900)),
        await measure("zoom in", zoomTo(0.1, 1.5), true),
        await measure("zoom out", zoomTo(1.5, 0.1), true),
      ];
    }, Number(args.seconds));
    lines.push(...results);
    if (args.extra) {
      lines.push(
        await page.evaluate(() => {
          const stats = window.bench.getApp().canvasLayers.backend?.getStats();
          return stats
            ? Object.entries(stats.extra)
                .map(([key, value]) => `  ${key}: ${value}`)
                .join("\n")
            : "";
        }),
      );
    }
  } finally {
    await browser.close();
  }
  return lines.join("\n");
};

for (const id of (positionals[0] ?? "webgl,canvas").split(",")) {
  console.log(await run(id));
}
server.close();
