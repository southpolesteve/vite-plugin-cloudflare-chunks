import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createPackageNamer } from "../src/package-name.mjs";

const tempDirs: string[] = [];

function makeTempDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "cf-chunks-pkg-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("createPackageNamer", () => {
  it("resolves standard and scoped packages with versions from package.json", () => {
    const root = makeTempDir();
    const zodDir = path.join(root, "node_modules/zod/v4/classic");
    const scopedDir = path.join(root, "node_modules/@cloudflare/kumo/dist");
    mkdirSync(zodDir, { recursive: true });
    mkdirSync(scopedDir, { recursive: true });

    writeFileSync(
      path.join(root, "node_modules/zod/package.json"),
      JSON.stringify({ name: "zod", version: "4.6.7" }),
    );
    writeFileSync(
      path.join(root, "node_modules/@cloudflare/kumo/package.json"),
      JSON.stringify({ name: "@cloudflare/kumo", version: "2.19.1" }),
    );

    const namer = createPackageNamer();
    expect(namer(path.join(zodDir, "schemas.js"))).toBe("pkg-zod-v4.6.7");
    expect(namer(path.join(scopedDir, "index.js?v=123#hash"))).toBe("pkg-cloudflare--kumo-v2.19.1");
  });

  it("separates duplicate major versions in pnpm virtual store and nested node_modules", () => {
    const root = makeTempDir();
    const pnpmZod3 = path.join(root, "node_modules/.pnpm/zod@3.25.76/node_modules/zod/lib");
    const pnpmZod4 = path.join(root, "node_modules/.pnpm/zod@4.6.7_peer@1/node_modules/zod/v4");
    mkdirSync(pnpmZod3, { recursive: true });
    mkdirSync(pnpmZod4, { recursive: true });

    writeFileSync(
      path.join(root, "node_modules/.pnpm/zod@3.25.76/node_modules/zod/package.json"),
      JSON.stringify({ name: "zod", version: "3.25.76" }),
    );
    writeFileSync(
      path.join(root, "node_modules/.pnpm/zod@4.6.7_peer@1/node_modules/zod/package.json"),
      JSON.stringify({ name: "zod", version: "4.6.7" }),
    );

    const namer = createPackageNamer();
    expect(namer(path.join(pnpmZod3, "index.js"))).toBe("pkg-zod-v3.25.76");
    expect(namer(path.join(pnpmZod4, "index.js"))).toBe("pkg-zod-v4.6.7");
  });

  it("walks past versionless subpath package.json stubs like solid-js/web", () => {
    const root = makeTempDir();
    const webDist = path.join(root, "node_modules/solid-js/web/dist");
    mkdirSync(webDist, { recursive: true });

    writeFileSync(
      path.join(root, "node_modules/solid-js/package.json"),
      JSON.stringify({ name: "solid-js", version: "1.9.20" }),
    );
    writeFileSync(
      path.join(root, "node_modules/solid-js/web/package.json"),
      JSON.stringify({ name: "solid-js/web", main: "dist/web.js" }),
    );

    const namer = createPackageNamer();
    expect(namer(path.join(webDist, "web.js"))).toBe("pkg-solid-js-v1.9.20");
  });

  it("handles Windows paths and ignores virtual or non-node_modules IDs", () => {
    const namer = createPackageNamer();
    expect(namer("\0virtual:astro:pages")).toBeUndefined();
    expect(namer("/repo/src/index.ts")).toBeUndefined();
    expect(
      namer("C:\\repo\\node_modules\\.pnpm\\hono@4.13.23\\node_modules\\hono\\dist\\index.js"),
    ).toBe("pkg-hono-v4.13.23");
  });
});
