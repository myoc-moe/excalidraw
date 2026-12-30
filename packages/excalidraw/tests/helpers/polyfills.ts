import { URL } from "node:url";

class ClipboardEvent {
  constructor(
    type: "paste" | "copy",
    eventInitDict: {
      clipboardData: DataTransfer;
    },
  ) {
    return Object.assign(
      new Event("paste", {
        bubbles: true,
        cancelable: true,
        composed: true,
      }),
      {
        clipboardData: eventInitDict.clipboardData,
      },
    ) as any as ClipboardEvent;
  }
}

type DataKind = "string" | "file";

class DataTransferItem {
  kind: DataKind;
  type: string;
  data: string | Blob;

  constructor(kind: DataKind, type: string, data: string | Blob) {
    this.kind = kind;
    this.type = type;
    this.data = data;
  }

  getAsString(callback: (data: string) => void): void {
    if (this.kind === "string") {
      callback(this.data as string);
    }
  }

  getAsFile(): File | null {
    if (this.kind === "file" && this.data instanceof File) {
      return this.data;
    }
    return null;
  }
}

class DataTransferItemList extends Array<DataTransferItem> {
  add(data: string | File, type: string = ""): void {
    if (typeof data === "string") {
      this.push(new DataTransferItem("string", type, data));
    } else if (data instanceof File) {
      this.push(new DataTransferItem("file", type, data));
    }
  }

  clear(): void {
    this.clear();
  }
}

class DataTransfer {
  public items: DataTransferItemList = new DataTransferItemList();

  get files() {
    return this.items
      .filter((item) => item.kind === "file")
      .map((item) => item.getAsFile()!);
  }

  add(data: string | File, type: string = ""): void {
    if (typeof data === "string") {
      this.items.add(data, type);
    } else {
      this.items.add(data);
    }
  }

  setData(type: string, value: string) {
    this.items.add(value, type);
  }

  getData(type: string) {
    return this.items.find((item) => item.type === type)?.data || "";
  }
}

// jsdom has no object URLs, no `Blob.text()` / `Blob.arrayBuffer()`, and its
// XMLHttpRequest does not load `blob:` URLs
const objectURLs = new Map<string, Blob>();

const getBlobBytes = (blob: Blob): Uint8Array => {
  const impl = Object.getOwnPropertySymbols(blob).find(
    (symbol) => symbol.description === "impl",
  )!;
  return (blob as any)[impl]._buffer;
};

export const PolyfillBlob = () => {
  Object.defineProperty(Blob.prototype, "arrayBuffer", {
    configurable: true,
    async value(this: Blob) {
      return new Uint8Array(getBlobBytes(this)).buffer;
    },
  });
  Object.defineProperty(Blob.prototype, "text", {
    configurable: true,
    async value(this: Blob) {
      return new TextDecoder().decode(new Uint8Array(getBlobBytes(this)));
    },
  });
};

/** the object URLs that were made and not revoked */
export const getLiveObjectURLs = () => [...objectURLs.keys()];

class URLWithObjectURLs extends URL {
  static createObjectURL(blob: any) {
    const url = `blob:test/${Math.random()}`;
    objectURLs.set(url, blob);
    return url;
  }

  static revokeObjectURL(url: string) {
    objectURLs.delete(url);
  }
}

class XMLHttpRequestWithObjectURLs extends XMLHttpRequest {
  private objectURL: string | null = null;

  open(method: string, url: string | globalThis.URL, ...rest: any[]) {
    if (String(url).startsWith("blob:")) {
      this.objectURL = String(url);
      return;
    }
    super.open(method, url, ...(rest as [boolean]));
  }

  overrideMimeType(mimeType: string) {
    if (!this.objectURL) {
      super.overrideMimeType(mimeType);
    }
  }

  send(body?: XMLHttpRequestBodyInit | null) {
    if (!this.objectURL) {
      super.send(body);
    } else if (!objectURLs.has(this.objectURL)) {
      throw new Error("NetworkError");
    }
  }

  get responseText() {
    if (!this.objectURL) {
      return super.responseText;
    }
    const bytes = getBlobBytes(objectURLs.get(this.objectURL)!);
    // a byte order mark wins over the type that the caller asks for
    if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
      return new TextDecoder().decode(new Uint8Array(bytes));
    }
    // as the browser decodes `x-user-defined`
    return Array.from(bytes, (byte) =>
      String.fromCharCode(byte < 0x80 ? byte : 0xf700 + byte),
    ).join("");
  }
}

export const testPolyfills = {
  ClipboardEvent,
  DataTransfer,
  DataTransferItem,
  // https://github.com/vitest-dev/vitest/pull/4164#issuecomment-2172729965
  URL: URLWithObjectURLs,
  XMLHttpRequest: XMLHttpRequestWithObjectURLs,
};

export const PolyfillLocalStorage = () => {
  // Node.js 25+ provides a native localStorage global that shadows jsdom's,
  // and jsdom's own localStorage also uses the native one -- both are broken
  // (empty objects without Storage methods). On older Node versions, jsdom
  // provides a working localStorage. This polyfill replaces localStorage on
  // all supported versions with a standard Storage implementation backed by
  // a Map, ensuring consistent behavior regardless of the Node.js version.
  const storage = new Map<string, string>();
  const storagePolyfill: Storage = {
    get length() {
      return storage.size;
    },
    clear() {
      storage.clear();
    },
    key(index) {
      return Array.from(storage.keys())[index] ?? null;
    },
    getItem(key) {
      return storage.get(key) ?? null;
    },
    setItem(key, value) {
      storage.set(key, value);
    },
    removeItem(key) {
      storage.delete(key);
    },
    *[Symbol.iterator]() {
      yield* storage.entries();
    },
  };

  Object.defineProperty(window, "localStorage", {
    value: storagePolyfill,
    writable: true,
    configurable: true,
  });
};
