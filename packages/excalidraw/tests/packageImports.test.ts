import fs from "fs";
import path from "path";

import * as element from "@excalidraw/element";

const ROOT = path.resolve(__dirname, "..");
const IGNORED = new Set(["node_modules", "dist", "types", "tests"]);

const getSources = (directory: string): string[] =>
  fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      return IGNORED.has(entry.name) ? [] : getSources(file);
    }
    return /(?<!\.test)(?<!\.d)\.tsx?$/.test(entry.name) ? [file] : [];
  });

// The packages are built one by one, and in a build each import from
// "@excalidraw/element/file" becomes one from "@myoc/element". A name that its
// index does not export stops the build of the host, and no build of ours.
it("MyOC: imports from the element package only what its index exports", () => {
  const missing: string[] = [];
  for (const file of getSources(ROOT)) {
    const source = fs.readFileSync(file, "utf8");
    for (const [, names] of source.matchAll(
      /import \{([^}]*)\} from "@excalidraw\/element(?:\/[^"]*)?"/g,
    )) {
      for (const item of names.split(",")) {
        const name = item.trim().split(" as ")[0];
        if (name && !name.startsWith("type ") && !(name in element)) {
          missing.push(`${path.relative(ROOT, file)}: ${name}`);
        }
      }
    }
  }
  expect(missing).toEqual([]);
});
