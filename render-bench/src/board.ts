import { restoreElements } from "@excalidraw/excalidraw";

import type { ExcalidrawElement } from "@excalidraw/element/types";
import type { BinaryFileData } from "@excalidraw/excalidraw/types";

import { createRandom } from "./random";

import type { Picture, createPictures } from "./pictures";

export type BoardName = "350" | "1000";

export type Board = {
  name: BoardName;
  elements: ExcalidrawElement[];
  files: BinaryFileData[];
  thumbnails: { id: string; file: File }[];
  spoilerIds: string[];
  /** longest side of each file, in px */
  sizes: Map<string, number>;
  /** size of the grid in the scene */
  width: number;
  height: number;
  /** middle of a place with many kinds of elements */
  detail: { x: number; y: number };
};

const CELL = { width: 640, height: 520 };
const WORDS =
  "light shadow sketch folder mood ocean paper harbor winter copper velvet study pose fabric window garden".split(
    " ",
  );
const COLORS = ["#1e1e1e", "#e03131", "#2f9e44", "#1971c2", "#f08c00"];
const FILLS = ["transparent", "#ffc9c9", "#b2f2bb", "#a5d8ff", "#ffec99"];

/** counts for both boards, besides the images */
const COUNTS = { text: 150, shape: 150, stroke: 100, gif: 10 };

export const createBoard = (
  name: BoardName,
  pictures: Awaited<ReturnType<typeof createPictures>>,
): Board => {
  const count = Number(name);
  const random = createRandom(20261229 + count);
  const columns = Math.ceil(Math.sqrt(count * 1.2));
  const rows = Math.ceil(count / columns);
  const elements: Record<string, any>[] = [];
  const files: BinaryFileData[] = [];
  const thumbnails: Board["thumbnails"] = [];
  const spoilerIds: string[] = [];

  const base = (type: string, id: string) => ({
    type,
    id,
    seed: random.int(1, 2 ** 30),
    versionNonce: random.int(1, 2 ** 30),
    version: 1,
    strokeColor: random.pick(COLORS),
    updated: 1,
  });

  const sizes: Board["sizes"] = new Map();
  const addFile = (id: string, picture: Picture) => {
    sizes.set(id, Math.max(picture.width, picture.height));
    const own = new Uint8Array(16);
    crypto.getRandomValues(own);
    files.push({
      id: id as BinaryFileData["id"],
      mimeType: picture.mimeType,
      blob: new Blob([picture.blob, own], { type: picture.mimeType }),
      created: 1,
    } as BinaryFileData);
    if (picture.mimeType !== "image/gif") {
      thumbnails.push({
        id,
        file: new File([picture.thumbnail], `${id}`, {
          type: picture.mimeType,
        }),
      });
    }
  };

  /** the number of extras of a kind that are due after image `index` */
  const due = (total: number, index: number) =>
    Math.floor(((index + 1) * total) / count) -
    Math.floor((index * total) / count);

  /** a frame around the images 2 to 3 of a row, a bit smaller than they are */
  const frames = new Map<number, string>([
    [columns + 2, "frame0"],
    [columns * 4 + 7, "frame1"],
    [columns * 8 + 4, "frame2"],
  ]);
  const frameOf = new Map<number, string>();
  for (const [index, id] of frames) {
    frameOf.set(index, id);
    frameOf.set(index + 1, id);
  }

  for (let index = 0; index < count; index++) {
    const cellX = (index % columns) * CELL.width;
    const cellY = Math.floor(index / columns) * CELL.height;
    const isTransparent = index % 2 === 1;
    const picture = random.pick(isTransparent ? pictures.pngs : pictures.jpegs);
    const id = `image${index}`;
    const fit = Math.min(560 / picture.width, 440 / picture.height);
    const scale = fit * random.between(0.7, 1.1);
    const width = picture.width * scale;
    const height = picture.height * scale;
    const isCropped = index % 9 === 4;
    const crop = isCropped
      ? {
          x: picture.width * 0.15,
          y: picture.height * 0.1,
          width: picture.width * 0.6,
          height: picture.height * 0.7,
          naturalWidth: picture.width,
          naturalHeight: picture.height,
        }
      : null;
    addFile(id, picture);
    if (index % 113 === 60) {
      spoilerIds.push(id);
    }
    elements.push({
      ...base("image", id),
      fileId: id,
      status: "saved",
      x: cellX + 30 + random.between(0, 30),
      y: cellY + 30 + random.between(0, 30),
      width: crop ? width * 0.6 : width,
      height: crop ? height * 0.7 : height,
      crop,
      scale: [index % 11 === 5 ? -1 : 1, index % 23 === 9 ? -1 : 1],
      angle: index % 8 === 3 ? random.between(-0.6, 0.6) : 0,
      roundness: index % 3 === 0 ? { type: 3 } : null,
      opacity: index % 17 === 8 ? 50 : 100,
      frameId: frameOf.get(index) ?? null,
      link: index % 40 === 12 ? "https://example.com" : null,
    });

    // The next image can cover a part of these, so their order counts.
    for (let i = 0; i < due(COUNTS.stroke, index); i++) {
      const points: [number, number][] = [];
      const length = random.between(300, 700);
      const wave = random.between(20, 90);
      for (let step = 0; step <= 60; step++) {
        const t = step / 60;
        points.push([
          t * length,
          Math.sin(t * Math.PI * random.pick([2, 2.02])) * wave,
        ]);
      }
      elements.push({
        ...base("freedraw", `stroke${index}-${i}`),
        x: cellX + 250,
        y: cellY + random.between(150, 380),
        width: length,
        height: wave * 2,
        points,
        pressures: [],
        simulatePressure: true,
        strokeWidth: random.pick([1, 2, 4]),
      });
    }
    for (let i = 0; i < due(COUNTS.shape, index); i++) {
      const type = ["rectangle", "ellipse", "diamond", "arrow", "line"][
        (index + i) % 5
      ];
      const x = cellX + random.between(180, 420);
      const y = cellY + random.between(100, 380);
      const width = random.between(120, 360);
      const height = random.between(60, 220);
      elements.push({
        ...base(type, `shape${index}-${i}`),
        x,
        y,
        width,
        height,
        backgroundColor: random.pick(FILLS),
        fillStyle: random.pick(["hachure", "solid", "cross-hatch"]),
        strokeWidth: random.pick([1, 2, 4]),
        roughness: random.pick([0, 1, 2]),
        angle: index % 6 === 0 ? random.between(-0.5, 0.5) : 0,
        opacity: index % 10 === 7 ? 60 : 100,
        ...(type === "arrow" || type === "line"
          ? {
              backgroundColor: "transparent",
              points: [
                [0, 0],
                [width / 2, height],
                [width, height / 3],
              ],
              roundness: { type: 2 },
              ...(type === "arrow" && { endArrowhead: "arrow" }),
            }
          : {}),
      });
    }
    for (let i = 0; i < due(COUNTS.text, index); i++) {
      const text = Array.from({ length: random.int(1, 3) }, () =>
        Array.from({ length: random.int(2, 5) }, () => random.pick(WORDS)).join(
          " ",
        ),
      ).join("\n");
      const fontSize = random.pick([16, 20, 28, 36]);
      const lines = text.split("\n");
      elements.push({
        ...base("text", `text${index}-${i}`),
        x: cellX + random.between(40, 260),
        y: cellY + random.between(20, 420),
        width: Math.max(...lines.map((line) => line.length)) * fontSize * 0.55,
        height: lines.length * fontSize * 1.25,
        text,
        originalText: text,
        fontSize,
        fontFamily: random.pick([5, 6, 8]),
        lineHeight: 1.25,
        autoResize: true,
      });
    }
    for (let i = 0; i < due(COUNTS.gif, index); i++) {
      const gif = pictures.gifs[Math.floor((index * COUNTS.gif) / count)];
      const gifId = `gif${index}-${i}`;
      addFile(gifId, gif);
      elements.push({
        ...base("image", gifId),
        fileId: gifId,
        status: "saved",
        x: cellX + 420,
        y: cellY + 330,
        width: 200,
        height: 150,
        scale: [1, 1],
        crop: null,
        gifPlayback: { frameIndex: 0, speed: 1, playing: false },
      });
    }
    // its children come before a frame
    const frameId = frames.get(index - 1);
    if (frameId) {
      elements.push({
        ...base("frame", frameId),
        name: frameId,
        x: cellX - CELL.width + 60,
        y: cellY + 60,
        width: CELL.width * 2 - 140,
        height: CELL.height - 140,
      });
    }
  }
  elements.push({
    ...base("embeddable", "embed0"),
    x: CELL.width * 3 + 120,
    y: CELL.height * 2 + 100,
    width: 420,
    height: 280,
    link: "https://example.org/a-page",
    backgroundColor: "transparent",
  });

  return {
    name,
    elements: restoreElements(elements as any, null) as ExcalidrawElement[],
    files,
    thumbnails,
    sizes,
    spoilerIds,
    width: columns * CELL.width,
    height: rows * CELL.height,
    detail: { x: CELL.width * 3.4, y: CELL.height * 1.9 },
  };
};
