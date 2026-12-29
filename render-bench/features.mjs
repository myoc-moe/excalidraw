#!/usr/bin/env node
/** Pictures of single features, WebGL against Canvas 2D, on real screenshots of
 * the page. Prints the share of px that differ, and writes both. */
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const dist = path.join(here, "dist");
const out = path.join(here, "out", "features");
fs.mkdirSync(out, { recursive: true });
const TYPES = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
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

const setUp = async () => {
  const app = window.bench.getApp();
  const { restoreElements } = window.bench;
  const canvas = document.createElement("canvas");
  canvas.width = 1200;
  canvas.height = 800;
  const context = canvas.getContext("2d");
  context.fillStyle = "#d9480f";
  context.fillRect(0, 0, 1200, 800);
  context.fillStyle = "#1864ab";
  context.fillRect(0, 0, 600, 400);
  context.fillStyle = "#fff";
  context.font = "200px sans-serif";
  context.fillText("TOP", 100, 300);
  const jpeg = await new Promise((resolve) =>
    canvas.toBlob(resolve, "image/jpeg", 0.95),
  );
  // EXIF orientation 6: a phone that was held upright
  const exif = new Uint8Array([
    0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0, 0, 0x4d, 0x4d, 0, 0x2a,
    0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0,
  ]);
  const turned = new Blob([jpeg.slice(0, 2), exif, jpeg.slice(2)], {
    type: "image/jpeg",
  });
  const svg = new Blob(
    [
      `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="200" viewBox="0 0 300 200"><rect x="10" y="10" width="280" height="180" rx="30" fill="#ffe066" stroke="#222" stroke-width="6"/><circle cx="90" cy="100" r="50" fill="#e03131"/><text x="150" y="120" font-size="50">SVG</text></svg>`,
    ],
    { type: "image/svg+xml" },
  );
  const image = (id, fileId, x, y, width, height, rest = {}) => ({
    type: "image",
    id,
    fileId,
    status: "saved",
    x,
    y,
    width,
    height,
    scale: [1, 1],
    ...rest,
  });
  const text = (id, containerId, content, x, y, width, rest = {}) => ({
    type: "text",
    id,
    containerId,
    text: content,
    originalText: content,
    x,
    y,
    width,
    height: 25,
    fontSize: 20,
    fontFamily: 5,
    textAlign: "center",
    verticalAlign: "middle",
    lineHeight: 1.25,
    ...rest,
  });
  app.updateScene({
    elements: restoreElements(
      [
        image("jpeg", "jpeg", 40, 40, 300, 200),
        image("turned", "turned", 380, 40, 140, 210),
        image("svg", "svg", 560, 40, 300, 200),
        image("cropped", "jpeg", 40, 280, 200, 150, {
          crop: {
            x: 100,
            y: 100,
            width: 800,
            height: 600,
            naturalWidth: 1200,
            naturalHeight: 800,
          },
          roundness: { type: 3 },
        }),
        image("lost", "lost", 270, 280, 150, 120),
        image("loading", "loading", 270, 420, 150, 60, { angle: 0.3 }),
        {
          type: "rectangle",
          id: "box",
          x: 460,
          y: 290,
          width: 200,
          height: 90,
          backgroundColor: "#a5d8ff",
          fillStyle: "solid",
          boundElements: [{ type: "text", id: "label" }],
        },
        text("label", "box", "in a box", 505, 322, 110),
        {
          type: "arrow",
          id: "arrow",
          x: 700,
          y: 300,
          width: 260,
          height: 60,
          points: [
            [0, 0],
            [260, 60],
          ],
          endArrowhead: "arrow",
          boundElements: [{ type: "text", id: "arrowLabel" }],
        },
        text("arrowLabel", "arrow", "yes", 812, 317, 36),
        {
          type: "stickynote",
          id: "note",
          x: 480,
          y: 420,
          width: 160,
          height: 160,
          backgroundColor: "#ffec99",
        },
        {
          type: "ellipse",
          id: "dashed",
          x: 700,
          y: 420,
          width: 200,
          height: 120,
          strokeStyle: "dashed",
          strokeWidth: 4,
          backgroundColor: "#b2f2bb",
          angle: 0.4,
          opacity: 70,
        },
        {
          type: "line",
          id: "line",
          x: 60,
          y: 480,
          width: 350,
          height: 80,
          strokeStyle: "dotted",
          strokeWidth: 2,
          points: [
            [0, 0],
            [120, 80],
            [350, 10],
          ],
        },
      ],
      null,
    ),
  });
  app.addFiles([
    { id: "jpeg", mimeType: "image/jpeg", blob: jpeg, created: 1 },
    { id: "turned", mimeType: "image/jpeg", blob: turned, created: 1 },
    { id: "svg", mimeType: "image/svg+xml", blob: svg, created: 1 },
  ]);
  // a file that never ends to load
  app.imageCache.set("loading", {
    image: new Promise(() => {}),
    mimeType: "image/jpeg",
  });
  app.setState({ zoom: { value: 1 }, scrollX: 40, scrollY: 40 });
};

const VIEWS = {
  plain: {},
  "zoom 235%": { zoom: { value: 2.35 }, scrollX: -340, scrollY: -230 },
  "zoom 45%": { zoom: { value: 0.45 }, scrollX: 300, scrollY: 200 },
  dark: { theme: "dark" },
  flipped: { viewpointFlip: { horizontal: true, vertical: false } },
  "turned 30 degrees": { viewpointRotation: 0.52, zoom: { value: 0.8 } },
  "crop editor": { croppingElementId: "cropped", isCropping: false },
  "line grid": { gridModeEnabled: true },
  selected: { selectedElementIds: { jpeg: true, box: true } },
};

try {
  const shots = {};
  for (const id of ["canvas", "webgl"]) {
    const page = await browser.newPage({
      viewport: { width: 1100, height: 700 },
    });
    page.on("pageerror", (error) => console.log(id, "error:", error.message));
    page.on("console", (message) => {
      if (message.type() === "error" && !/404|unload/.test(message.text())) {
        console.log(id, message.text().slice(0, 200));
      }
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.waitForFunction(() => window.bench?.backends.length);
    await page.evaluate(
      (id) =>
        window.bench.openEmpty(
          window.bench.backends.find(
            (backend) => (backend.id ?? "canvas") === id,
          ),
        ),
      id,
    );
    await page.addStyleTag({
      content:
        ".chip, .layer-ui__wrapper, .frame-name { display: none !important }",
    });
    await page.evaluate(setUp);
    await page.waitForTimeout(1500);
    for (const [name, view] of Object.entries(VIEWS)) {
      await page.evaluate((view) => {
        const app = window.bench.getApp();
        app.setState({
          zoom: { value: 1 },
          scrollX: 40,
          scrollY: 40,
          theme: "light",
          viewpointFlip: { horizontal: false, vertical: false },
          viewpointRotation: 0,
          croppingElementId: null,
          gridModeEnabled: false,
          selectedElementIds: {},
          ...view,
        });
      }, view);
      await page.waitForTimeout(1100);
      (shots[name] ??= {})[id] = (
        await page.screenshot({ path: path.join(out, `${name}-${id}.png`) })
      ).toString("base64");
    }
    await page.close();
  }
  const page = await browser.newPage();
  for (const [name, pair] of Object.entries(shots)) {
    const result = await page.evaluate(
      async ([a, b]) => {
        const read = async (data) => {
          const image = new Image();
          image.src = `data:image/png;base64,${data}`;
          await image.decode();
          const canvas = document.createElement("canvas");
          canvas.width = image.width;
          canvas.height = image.height;
          const context = canvas.getContext("2d");
          context.drawImage(image, 0, 0);
          return context.getImageData(0, 0, image.width, image.height).data;
        };
        const [x, y] = [await read(a), await read(b)];
        let some = 0;
        let much = 0;
        for (let i = 0; i < x.length; i += 4) {
          const far = Math.max(
            Math.abs(x[i] - y[i]),
            Math.abs(x[i + 1] - y[i + 1]),
            Math.abs(x[i + 2] - y[i + 2]),
          );
          some += far > 16 ? 1 : 0;
          much += far > 64 ? 1 : 0;
        }
        const all = x.length / 400;
        return [some / all, much / all];
      },
      [pair.canvas, pair.webgl],
    );
    console.log(
      `${name.padEnd(20)} ${result[0].toFixed(2)}% differ, ${result[1].toFixed(
        2,
      )}% by much`,
    );
  }
} finally {
  await browser.close();
  server.close();
}
