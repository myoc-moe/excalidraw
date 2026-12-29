import { vi } from "vitest";

const UA = {
  ipadSafari:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1.1 Safari/605.1.15",
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.0.0 Mobile/15E148 Safari/604.1",
  // a web view has no "Safari"
  iphoneApp:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 florefMobile",
  chrome:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  androidApp:
    "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36",
  firefox:
    "Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0",
};

describe("isIOS", () => {
  const touch = Object.getOwnPropertyDescriptor(
    Document.prototype,
    "ontouchend",
  )!;

  afterEach(() => {
    vi.unstubAllGlobals();
    delete (document as any).ontouchend;
    Object.defineProperty(Document.prototype, "ontouchend", touch);
  });

  it("loads in a worker of an iPhone, which has no window", async () => {
    vi.stubGlobal("navigator", {
      userAgent: UA.iphoneSafari,
      platform: "iPhone",
    });
    vi.stubGlobal("window", undefined);
    vi.stubGlobal("document", undefined);
    vi.resetModules();
    const { isIOS } = await import("../src/editorInterface");
    expect(isIOS).toBe(true);
  });

  it.each([
    ["Safari on iPad", UA.ipadSafari, "MacIntel", true, true],
    ["Safari on Mac", UA.ipadSafari, "MacIntel", false, false],
    ["Safari on iPhone", UA.iphoneSafari, "iPhone", true, true],
    ["Chrome on iPhone", UA.iphoneChrome, "iPhone", true, true],
    ["the iOS app on iPhone", UA.iphoneApp, "iPhone", true, true],
    [
      "iPhone that asks for desktop websites",
      UA.ipadSafari,
      "MacIntel",
      true,
      true,
    ],
    ["Chrome", UA.chrome, "Win32", false, false],
    ["the Android WebView", UA.androidApp, "Linux armv81", true, false],
    ["Firefox", UA.firefox, "Linux x86_64", false, false],
  ])("%s", async (_, userAgent, platform, hasTouch, expected) => {
    vi.stubGlobal("navigator", { userAgent, platform });
    if (hasTouch) {
      (document as any).ontouchend = null;
    } else {
      // jsdom has it
      delete (Document.prototype as any).ontouchend;
    }
    vi.resetModules();
    const { isIOS } = await import("../src/editorInterface");
    expect(isIOS).toBe(expected);
  });
});
