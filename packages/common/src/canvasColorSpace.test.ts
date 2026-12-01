import { vi } from "vitest";

import {
  getCanvasColorSpace,
  getCanvasContext2D,
  getImageDataInSRGB,
  setCanvasColorSpace,
} from "./canvasColorSpace";

/** a browser whose canvases take `colorSpace` (or not, like Firefox) */
const mockCanvasColorSpaceSupport = (supported: boolean) =>
  vi
    .spyOn(HTMLCanvasElement.prototype, "getContext")
    .mockImplementation(function (
      this: HTMLCanvasElement,
      _type: string,
      settings?: CanvasRenderingContext2DSettings,
    ) {
      return {
        getContextAttributes: () => ({
          colorSpace: supported ? settings?.colorSpace ?? "srgb" : "srgb",
        }),
      } as unknown as CanvasRenderingContext2D;
    } as any);

const mockWideGamutDisplay = (wide: boolean) =>
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query: string) =>
      ({
        matches: wide && query === "(color-gamut: p3)",
      } as MediaQueryList),
  );

describe("MyOC: canvas color space", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    // re-resolve for the next test
    setCanvasColorSpace("srgb");
    setCanvasColorSpace("auto");
  });

  it("is Display P3 on a wide-gamut display that supports it (auto)", () => {
    mockCanvasColorSpaceSupport(true);
    mockWideGamutDisplay(true);
    setCanvasColorSpace("auto");
    expect(getCanvasColorSpace()).toBe("display-p3");
  });

  it("stays sRGB on an sRGB display (auto)", () => {
    mockCanvasColorSpaceSupport(true);
    mockWideGamutDisplay(false);
    setCanvasColorSpace("auto");
    expect(getCanvasColorSpace()).toBe("srgb");
  });

  it("falls back to sRGB where canvases have no color space (Firefox)", () => {
    mockCanvasColorSpaceSupport(false);
    mockWideGamutDisplay(true);
    setCanvasColorSpace("display-p3");
    expect(getCanvasColorSpace()).toBe("srgb");
  });

  it("stays sRGB with a matchMedia that returns nothing", () => {
    mockCanvasColorSpaceSupport(true);
    vi.spyOn(window, "matchMedia").mockReturnValue(
      undefined as unknown as MediaQueryList,
    );
    setCanvasColorSpace("auto");
    expect(getCanvasColorSpace()).toBe("srgb");
  });

  it("can be forced to sRGB on a wide-gamut display", () => {
    mockCanvasColorSpaceSupport(true);
    mockWideGamutDisplay(true);
    setCanvasColorSpace("srgb");
    expect(getCanvasColorSpace()).toBe("srgb");
  });

  it("creates scene contexts in the color space, keeping other settings", () => {
    const getContext = mockCanvasColorSpaceSupport(true);
    mockWideGamutDisplay(true);
    setCanvasColorSpace("auto");
    getCanvasContext2D(document.createElement("canvas"), {
      willReadFrequently: true,
    });
    expect(getContext).toHaveBeenLastCalledWith("2d", {
      willReadFrequently: true,
      colorSpace: "display-p3",
    });
  });

  it("reads pixels back in sRGB", () => {
    const getImageData = vi.fn();
    getImageDataInSRGB(
      { getImageData } as unknown as CanvasRenderingContext2D,
      1,
      2,
      3,
      4,
    );
    expect(getImageData).toHaveBeenCalledWith(1, 2, 3, 4, {
      colorSpace: "srgb",
    });
  });
});
