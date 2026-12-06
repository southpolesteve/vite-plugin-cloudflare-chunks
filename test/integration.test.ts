import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBuilder } from "vite";
import { afterEach, describe, expect, it } from "vitest";
import { cloudflareChunks } from "../src/index.mjs";

const tempDirs: string[] = [];

function makeFixture() {
  const dir = mkdtempSync(path.join(os.tmpdir(), "cf-chunks-e2e-"));
  tempDirs.push(dir);
  mkdirSync(path.join(dir, "src"), { recursive: true });
  symlinkSync(path.resolve("node_modules"), path.join(dir, "node_modules"), "junction");

  writeFileSync(
    path.join(dir, "index.html"),
    `<!doctype html><html><body><script type="module" src="/src/client.ts"></script></body></html>\n`,
  );
  writeFileSync(path.join(dir, "src/client.ts"), `console.log("client-only");\n`);
  writeFileSync(
    path.join(dir, "src/worker.ts"),
    `import { Hono } from "hono";
import { z } from "zod";

const schema = z.object({ name: z.string().min(1) });
const app = new Hono();
app.get("/health", (c) => c.json({ ok: true, rev: "v1" }));
app.post("/echo", async (c) => {
  const body = schema.parse(await c.req.json());
  return c.json(body);
});
export default app;
`,
  );

  return dir;
}

async function runBuild(
  root: string,
  strategy: "monolith" | "adaptive",
  extraOpts: Record<string, unknown> = {},
) {
  const builder = await createBuilder({
    root,
    logLevel: "silent",
    environments: {
      worker: {
        resolve: {
          noExternal: true,
          conditions: ["workerd", "worker", "module", "import", "default"],
        },
        build: {
          outDir: "dist/worker",
          ssr: true,
          rolldownOptions: {
            input: { index: path.join(root, "src/worker.ts") },
            preserveEntrySignatures: "strict",
          },
        },
      },
      prerender: {
        resolve: {
          noExternal: true,
          conditions: ["workerd", "worker", "module", "import", "default"],
        },
        build: {
          outDir: "dist/prerender",
          ssr: true,
          rolldownOptions: {
            input: { index: path.join(root, "src/worker.ts") },
          },
        },
      },
    },
    plugins: [cloudflareChunks({ strategy, report: true, ...extraOpts })],
  });
  await builder.buildApp();
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("Vite 8 + Rolldown integration", () => {
  it("splits Worker chunks cleanly, skips client/prerender, and measures >85% app-edit reuse", async () => {
    const root = makeFixture();

    await runBuild(root, "monolith");
    await runBuild(root, "adaptive");

    // 1-line behavioral edit
    const workerFile = path.join(root, "src/worker.ts");
    writeFileSync(workerFile, readFileSync(workerFile, "utf8").replace(`rev: "v1"`, `rev: "v2"`));

    await runBuild(root, "monolith");
    await runBuild(root, "adaptive");

    // Verify client has zero pkg/ leakage and prerender was skipped
    expect(existsSync(path.join(root, "dist/client/pkg"))).toBe(false);
    expect(existsSync(path.join(root, ".cloudflare/chunk-report/prerender--adaptive.json"))).toBe(
      false,
    );

    // Verify adaptive report shows high cache reuse and monolith shows 0%
    const monolith = JSON.parse(
      readFileSync(path.join(root, ".cloudflare/chunk-report/worker--monolith.json"), "utf8"),
    );
    const adaptive = JSON.parse(
      readFileSync(path.join(root, ".cloudflare/chunk-report/worker--adaptive.json"), "utf8"),
    );

    expect(monolith.summary.chunkCount).toBe(1);
    expect(monolith.diffVsPrevious.unchangedPct).toBe(0);
    expect(adaptive.summary.chunkCount).toBeGreaterThanOrEqual(3);
    expect(adaptive.diffVsPrevious.unchangedPct).toBeGreaterThan(85);

    // Verify cf-chunks-report CLI outputs a valid Markdown comparison table
    const reportOut = execFileSync(
      process.execPath,
      [path.resolve("bin/cf-chunks-report.mjs"), path.join(root, ".cloudflare/chunk-report")],
      { encoding: "utf8" },
    );
    expect(reportOut).toContain("### Environment: `worker`");
    expect(reportOut).toContain("| `monolith` |");
    expect(reportOut).toContain("| `adaptive` |");
  });

  it("falls back cleanly when vendorEntriesAware is used with preserveEntrySignatures: strict", async () => {
    const root = makeFixture();
    await runBuild(root, "adaptive", { vendorEntriesAware: true });
    const report = JSON.parse(
      readFileSync(
        path.join(root, ".cloudflare/chunk-report/worker--adaptive-entries-aware.json"),
        "utf8",
      ),
    );
    expect(report.entriesAwareFallback).toBe(true);
    expect(report.summary.chunkCount).toBeGreaterThanOrEqual(3);
  });
});
