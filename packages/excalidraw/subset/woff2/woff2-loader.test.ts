import fs from "fs";
import path from "path";

import { FONT_FAMILY, FONT_METADATA } from "@excalidraw/common";
import { vi } from "vitest";

import { getWoff2FontMetrics, subsetToBinary } from "../subset-shared.chunk";

const NUNITO = path.resolve(
  __dirname,
  "../../fonts/Nunito/Nunito-Regular-XRXI3I6Li01BKofiOc5wtlZ2di8HDIkhdTQ3j6zbXWjgeg.woff2",
);

const readFont = () => {
  const { buffer, byteOffset, byteLength } = fs.readFileSync(NUNITO);
  return buffer.slice(byteOffset, byteOffset + byteLength) as ArrayBuffer;
};

// A Content-Security-Policy without 'unsafe-eval' blocks code made from a
// string. The hosts of the fork use such a policy.
describe("MyOC regression: the font module makes no code from strings", () => {
  const blocked = vi.fn(() => {
    throw new EvalError("blocked by the test");
  });

  beforeAll(() => {
    vi.stubGlobal("Function", blocked);
    vi.stubGlobal("eval", blocked);
  });

  afterAll(() => {
    vi.unstubAllGlobals();
  });

  it("reads the metrics of a font", async () => {
    const { unitsPerEm, ascender, descender } =
      FONT_METADATA[FONT_FAMILY.Nunito].metrics;

    expect(await getWoff2FontMetrics(readFont())).toMatchObject({
      unitsPerEm,
      ascender,
      descender,
    });
    expect(blocked).not.toHaveBeenCalled();
  });

  it("subsets a font to a smaller font with the same metrics", async () => {
    const font = readFont();
    const subset = await subsetToBinary(
      font,
      [..."abc"].map((c) => c.codePointAt(0)!),
    );

    expect(subset.byteLength).toBeGreaterThan(0);
    expect(subset.byteLength).toBeLessThan(font.byteLength / 2);
    expect(await getWoff2FontMetrics(subset)).toEqual(
      await getWoff2FontMetrics(font),
    );
    expect(blocked).not.toHaveBeenCalled();
  });
});
