import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBuilder } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { cloudflareChunks } from "../src/index.mjs";

const tempDirs: string[] = [];

function makeTempDir() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "cf-chunks-assets-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

async function buildWorker(root: string, outDir: string, opts: Record<string, unknown> = {}) {
  const builder = await createBuilder({
    root,
    configFile: false,
    logLevel: "silent",
    environments: {
      worker: {
        resolve: {
          noExternal: true,
          conditions: ["workerd", "worker", "module", "import", "default"],
        },
        build: {
          outDir,
          ssr: true,
          rolldownOptions: {
            input: { index: path.join(root, "src/worker.ts") },
            preserveEntrySignatures: "strict",
          },
        },
      },
    },
    plugins: [cloudflareChunks({ strategy: "adaptive", override: true, report: true, ...opts })],
  });
  await builder.build(builder.environments.worker);
}

describe("inline assets and extraGroups", () => {
  it("splits large ?raw leaf assets into separate per-asset chunks and preserves cache reuse on edits", async () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, "src/assets"), { recursive: true });

    // Large eager asset (> 20 KB) + large lazy asset (> 20 KB) + tiny asset (< 20 KB)
    writeFileSync(path.join(root, "src/assets/eager-font.txt"), "A".repeat(45_000));
    writeFileSync(path.join(root, "src/assets/lazy-font.txt"), "B".repeat(55_000));
    writeFileSync(path.join(root, "src/assets/tiny.txt"), "small-snippet");
    writeFileSync(
      path.join(root, "src/lazy-route.ts"),
      `import lazyFont from "./assets/lazy-font.txt?raw";\nexport function renderOg() { return lazyFont.length; }\n`,
    );
    writeFileSync(
      path.join(root, "src/worker.ts"),
      `import eagerFont from "./assets/eager-font.txt?raw";
import tiny from "./assets/tiny.txt?raw";
export default {
  async fetch(req: Request) {
    if (req.url.endsWith("/og")) {
      const { renderOg } = await import("./lazy-route.ts");
      return new Response(String(renderOg()));
    }
    return new Response("v1:" + eagerFont.length + ":" + tiny.length);
  },
};
`,
    );

    await buildWorker(root, "dist/a");

    // 1-line edit in worker handler
    const workerPath = path.join(root, "src/worker.ts");
    writeFileSync(workerPath, readFileSync(workerPath, "utf8").replace("v1:", "v2:"));
    await buildWorker(root, "dist/b");

    const report = JSON.parse(
      readFileSync(path.join(root, ".cloudflare/chunk-report/worker--adaptive.json"), "utf8"),
    );

    const assetChunks = report.chunks.filter((c: { fileName: string }) =>
      c.fileName.startsWith("pkg/asset-"),
    );
    // Eager and lazy large assets get separate chunks; tiny asset stays inlined
    expect(assetChunks.length).toBe(2);
    expect(assetChunks.some((c: { fileName: string }) => c.fileName.includes("eager-font"))).toBe(
      true,
    );
    expect(assetChunks.some((c: { fileName: string }) => c.fileName.includes("lazy-font"))).toBe(
      true,
    );
    expect(assetChunks.some((c: { fileName: string }) => c.fileName.includes("tiny"))).toBe(false);

    // Lazy font is NOT in the eager static graph
    expect(report.summary.staticGraph.rawBytes).toBeLessThan(65_000);

    // 1-line handler edit preserves >95% of bytes
    expect(report.diffVsPrevious.unchangedPct).toBeGreaterThan(95);
  });

  it("supports splitInlineAssets: false and custom extraGroups", async () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, "src/data"), { recursive: true });

    writeFileSync(
      path.join(root, "src/data/lookup-table.ts"),
      `export const TABLE = ${JSON.stringify("X".repeat(40_000))};\n`,
    );
    writeFileSync(path.join(root, "src/data/blob.txt"), "Z".repeat(35_000));
    writeFileSync(
      path.join(root, "src/worker.ts"),
      `import { TABLE } from "./data/lookup-table.ts";
import blob from "./data/blob.txt?raw";
export default {
  fetch() {
    return new Response("v1:" + TABLE.length + ":" + blob.length);
  },
};
`,
    );

    await buildWorker(root, "dist/custom", {
      splitInlineAssets: false,
      extraGroups: [
        {
          name: "lookup-table",
          test: /\/src\/data\/lookup-table\.ts$/,
          priority: 40,
          minSize: 0,
        },
      ],
    });

    const report = JSON.parse(
      readFileSync(path.join(root, ".cloudflare/chunk-report/worker--adaptive.json"), "utf8"),
    );
    expect(report.chunks.some((c: { name: string }) => c.name === "lookup-table")).toBe(true);
    expect(
      report.chunks.some((c: { fileName: string }) => c.fileName.startsWith("pkg/asset-")),
    ).toBe(false);
  });
});
