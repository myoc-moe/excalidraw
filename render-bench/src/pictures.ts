import { createRandom } from "./random";

/**
 * All pictures of the test are made here, in the browser, from a fixed seed.
 *
 * 20 pictures of 1 to 12 megapixels are encoded once. Each file of the board is
 * one of them with a few bytes of its own at the end, which every decoder
 * ignores. So the browser cannot share a decoded picture between two files, and
 * the page needs the memory for 20 files and not for 1,000.
 */
export type Picture = {
  mimeType: "image/jpeg" | "image/png" | "image/gif";
  width: number;
  height: number;
  blob: Blob;
  thumbnail: Blob;
};

const BASES = 10;
const THUMBNAIL_SIZE = 250;

const toBlob = (canvas: HTMLCanvasElement, type: string, quality?: number) =>
  new Promise<Blob>((resolve, reject) =>
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("no memory"))),
      type,
      quality,
    ),
  );

const createCanvas = (width: number, height: number) => {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
};

const createNoise = () => {
  const random = createRandom(99);
  const canvas = createCanvas(256, 256);
  const context = canvas.getContext("2d")!;
  const data = context.createImageData(256, 256);
  for (let i = 0; i < data.data.length; i += 4) {
    const value = random.int(0, 255);
    data.data.set([value, value, value, 26], i);
  }
  context.putImageData(data, 0, 0);
  return canvas;
};

const drawPicture = (
  context: CanvasRenderingContext2D,
  width: number,
  height: number,
  index: number,
  isTransparent: boolean,
  noise: HTMLCanvasElement,
) => {
  const random = createRandom(1000 + index * 7 + (isTransparent ? 500 : 0));
  const hue = (index * 36 + (isTransparent ? 18 : 0)) % 360;
  const size = Math.max(width, height);
  context.clearRect(0, 0, width, height);
  if (!isTransparent) {
    const gradient = context.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, `hsl(${hue}, 45%, 72%)`);
    gradient.addColorStop(1, `hsl(${hue + 40}, 55%, 30%)`);
    context.fillStyle = gradient;
    context.fillRect(0, 0, width, height);
  }
  for (let i = 0; i < 260; i++) {
    const x = random.between(0.08, 0.92) * width;
    const y = random.between(0.08, 0.92) * height;
    const radius = (random.between(0.01, 0.12) * size) / (1 + i / 90);
    context.fillStyle = `hsla(${hue + random.between(-40, 60)}, ${random.int(
      35,
      80,
    )}%, ${random.int(20, 80)}%, ${isTransparent ? 1 : 0.7})`;
    context.beginPath();
    if (i % 3) {
      context.ellipse(
        x,
        y,
        radius,
        radius * random.between(0.3, 1),
        random.between(0, 3),
        0,
        Math.PI * 2,
      );
    } else {
      for (let corner = 0; corner < 5; corner++) {
        context.lineTo(
          x + random.between(-1, 1) * radius,
          y + random.between(-1, 1) * radius,
        );
      }
    }
    context.fill();
  }
  // thin lines, where a picture that is not sharp shows
  context.lineWidth = Math.max(2, size / 900);
  for (let i = 0; i < 60; i++) {
    context.strokeStyle = i % 2 ? "#161616" : "#f4f4f4";
    context.beginPath();
    context.moveTo(
      random.between(0.1, 0.9) * width,
      random.between(0.1, 0.9) * height,
    );
    context.lineTo(
      random.between(0.1, 0.9) * width,
      random.between(0.1, 0.9) * height,
    );
    context.stroke();
  }
  context.fillStyle = "#161616";
  context.font = `700 ${size / 7}px sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  // the number tells which picture it is, and that it is not mirrored
  context.fillText(
    `${isTransparent ? "P" : "J"}${index}`,
    width / 2,
    height / 2,
  );
  if (!isTransparent) {
    context.fillStyle = context.createPattern(noise, "repeat")!;
    context.fillRect(0, 0, width, height);
  }
};

/** GIF89a. The code size never grows, because a clear code comes in time, so no
 * compression table is needed. */
export const createGif = (index: number, frames = 12): Blob => {
  const width = 160;
  const height = 120;
  const bytes: number[] = [];
  const word = (value: number) => bytes.push(value & 255, value >> 8);
  bytes.push(...[..."GIF89a"].map((char) => char.charCodeAt(0)));
  word(width);
  word(height);
  bytes.push(0xf6, 0, 0);
  for (let i = 0; i < 128; i++) {
    const wave = (shift: number) =>
      Math.round(
        127 + 120 * Math.sin((i / 128 + shift + index / 10) * Math.PI * 2),
      );
    bytes.push(wave(0), wave(0.33), wave(0.66));
  }
  bytes.push(0x21, 0xff, 11, ...[..."NETSCAPE2.0"].map((c) => c.charCodeAt(0)));
  bytes.push(3, 1, 0, 0, 0);
  for (let frame = 0; frame < frames; frame++) {
    bytes.push(0x21, 0xf9, 4, 4, 10, 0, 0, 0);
    bytes.push(0x2c);
    word(0);
    word(0);
    word(width);
    word(height);
    bytes.push(0, 7);
    const codes: number[] = [];
    const angle = (frame / frames) * Math.PI * 2;
    const x0 = width / 2 + Math.cos(angle) * 45;
    const y0 = height / 2 + Math.sin(angle) * 35;
    for (let i = 0; i < width * height; i++) {
      if (i % 120 === 0) {
        codes.push(128);
      }
      const x = i % width;
      const y = Math.floor(i / width);
      codes.push(
        Math.hypot(x - x0, y - y0) < 18
          ? 100
          : (Math.floor((x + y) / 12) * 7 + index * 9) % 96,
      );
    }
    codes.push(129);
    for (let start = 0; start < codes.length; start += 255) {
      const block = codes.slice(start, start + 255);
      bytes.push(block.length, ...block);
    }
    bytes.push(0);
  }
  bytes.push(0x3b);
  return new Blob([new Uint8Array(bytes)], { type: "image/gif" });
};

export const createPictures = async (
  onProgress: (done: number, total: number) => void,
): Promise<{ jpegs: Picture[]; pngs: Picture[]; gifs: Picture[] }> => {
  const noise = createNoise();
  const jpegs: Picture[] = [];
  const pngs: Picture[] = [];
  const canvas = createCanvas(1, 1);
  const thumbnail = createCanvas(1, 1);
  for (let i = 0; i < BASES * 2; i++) {
    onProgress(i, BASES * 2);
    const isTransparent = i % 2 === 1;
    const index = i >> 1;
    const pixels = (1 + (11 * index) / (BASES - 1)) * 1e6;
    const aspect = [1.5, 0.75, 1.78, 0.67, 1.33][index % 5];
    const width = Math.round(Math.sqrt(pixels * aspect));
    const height = Math.round(pixels / width);
    canvas.width = width;
    canvas.height = height;
    drawPicture(
      canvas.getContext("2d")!,
      width,
      height,
      index,
      isTransparent,
      noise,
    );
    const mimeType = isTransparent ? "image/png" : "image/jpeg";
    const scale = THUMBNAIL_SIZE / Math.max(width, height);
    thumbnail.width = Math.round(width * scale);
    thumbnail.height = Math.round(height * scale);
    const context = thumbnail.getContext("2d")!;
    context.imageSmoothingQuality = "high";
    context.drawImage(canvas, 0, 0, thumbnail.width, thumbnail.height);
    (isTransparent ? pngs : jpegs).push({
      mimeType,
      width,
      height,
      blob: await toBlob(canvas, mimeType, 0.85),
      thumbnail: await toBlob(thumbnail, mimeType, 0.8),
    });
  }
  canvas.width = 0;
  thumbnail.width = 0;
  const gifs = Array.from({ length: 10 }, (_, index) => {
    const blob = createGif(index);
    return {
      mimeType: "image/gif" as const,
      width: 160,
      height: 120,
      blob,
      thumbnail: blob,
    };
  });
  return { jpegs, pngs, gifs };
};
