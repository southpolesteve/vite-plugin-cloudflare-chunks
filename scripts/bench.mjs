#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBuilder } from "vite";
import { cloudflareChunks } from "../src/index.mjs";

const STRATEGIES = ["monolith", "vendor-split", "adaptive-100k", "adaptive", "per-package"];

const dir = mkdtempSync(path.join(os.tmpdir(), "cf-chunks-bench-"));
try {
  mkdirSync(path.join(dir, "src"), { recursive: true });
  symlinkSync(path.resolve("node_modules"), path.join(dir, "node_modules"), "junction");
  writeFileSync(
    path.join(dir, "src/worker.ts"),
    `import { Hono } from "hono";
import { z } from "zod";

const payload = z.object({ id: z.string(), count: z.number().int().nonnegative() });
const app = new Hono();
app.get("/health", (c) => c.json({ ok: true, rev: "bench-v1" }));
app.post("/validate", async (c) => {
  const parsed = payload.parse(await c.req.json());
  return c.json({ valid: true, parsed });
});
export default app;
`,
  );

  async function buildAll(benchmarkStartup = false) {
    for (const strategy of STRATEGIES) {
      const builder = await createBuilder({
        root: dir,
        logLevel: "silent",
        environments: {
          bench_worker: {
            resolve: {
              noExternal: true,
              conditions: ["workerd", "worker", "module", "import", "default"],
            },
            build: {
              outDir: `dist/${strategy}`,
              ssr: true,
              rolldownOptions: {
                input: { index: path.join(dir, "src/worker.ts") },
                preserveEntrySignatures: "strict",
              },
            },
          },
        },
        plugins: [cloudflareChunks({ strategy, report: true, benchmarkStartup, startupRuns: 5 })],
      });
      await builder.build(builder.environments.bench_worker);
    }
  }

  await buildAll();

  const workerPath = path.join(dir, "src/worker.ts");
  writeFileSync(workerPath, readFileSync(workerPath, "utf8").replace("bench-v1", "bench-v2"));
  await buildAll(true);

  const reportDir = path.join(dir, ".cloudflare/chunk-report");
  const md = execFileSync(process.execPath, [path.resolve("bin/cf-chunks-report.mjs"), reportDir], {
    encoding: "utf8",
  });
  console.log("\n" + md);

  const monolith = JSON.parse(
    readFileSync(path.join(reportDir, "bench_worker--monolith.json"), "utf8"),
  );
  const adaptive = JSON.parse(
    readFileSync(path.join(reportDir, "bench_worker--adaptive.json"), "utf8"),
  );
  const gzipDeltaPct =
    ((adaptive.summary.totalGzipBytes - monolith.summary.totalGzipBytes) /
      monolith.summary.totalGzipBytes) *
    100;

  if (adaptive.diffVsPrevious.unchangedPct < 85) {
    throw new Error(
      `Regression: adaptive cache reuse dropped to ${adaptive.diffVsPrevious.unchangedPct}% (< 85%)`,
    );
  }
  if (gzipDeltaPct > 5) {
    throw new Error(
      `Regression: adaptive gzip overhead reached +${gzipDeltaPct.toFixed(1)}% (> +5%)`,
    );
  }
  console.log(
    `[bench] PASS — adaptive reuse=${adaptive.diffVsPrevious.unchangedPct}%, gzip delta=${gzipDeltaPct >= 0 ? "+" : ""}${gzipDeltaPct.toFixed(1)}%`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
