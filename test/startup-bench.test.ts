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
import { cloudflareChunks, measureWorkerdStartup, resolveWorkerd } from "../src/index.mjs";

const tempDirs: string[] = [];

function makeTempDir(prefix = "cf-chunks-startup-") {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("workerd startup benchmark", () => {
  it("resolves the local workerd binary", () => {
    const found = resolveWorkerd(process.cwd());
    expect(found).not.toBeNull();
    expect(found?.bin).toBeTruthy();
  });

  it("measures real workerd startup on built Worker chunks and renders the report column", async () => {
    const root = makeTempDir();
    mkdirSync(path.join(root, "src"), { recursive: true });
    symlinkSync(path.resolve("node_modules"), path.join(root, "node_modules"), "junction");
    writeFileSync(
      path.join(root, "src/worker.ts"),
      `import { Hono } from "hono";
import { z } from "zod";
const schema = z.object({ ok: z.boolean() });
const app = new Hono();
app.get("/", (c) => c.json(schema.parse({ ok: true })));
export default app;
`,
    );

    for (const strategy of ["monolith", "adaptive"] as const) {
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
              outDir: `dist/${strategy}`,
              ssr: true,
              rolldownOptions: {
                input: { index: path.join(root, "src/worker.ts") },
                preserveEntrySignatures: "strict",
              },
            },
          },
        },
        plugins: [
          cloudflareChunks({
            strategy,
            override: true,
            report: true,
            benchmarkStartup: true,
            startupRuns: 3,
          }),
        ],
      });
      await builder.build(builder.environments.worker);
    }

    // Ensure dist/ was never polluted with probe files
    expect(existsSync(path.join(root, "dist/adaptive/__cf_chunks_startup_probe__.capnp"))).toBe(
      false,
    );

    const adaptiveReport = JSON.parse(
      readFileSync(path.join(root, ".cloudflare/chunk-report/worker--adaptive.json"), "utf8"),
    );
    expect(adaptiveReport.startup.ok).toBe(true);
    expect(adaptiveReport.startup.medianMs).toBeGreaterThan(0);
    expect(adaptiveReport.startup.emptyMedianMs).toBeGreaterThan(0);
    expect(adaptiveReport.startup.runs).toBe(3);

    const reportOut = execFileSync(
      process.execPath,
      [path.resolve("bin/cf-chunks-report.mjs"), path.join(root, ".cloudflare/chunk-report")],
      { encoding: "utf8" },
    );
    expect(reportOut).toContain("| Workerd Startup |");
    expect(reportOut).toContain("ms net");
  }, 30_000);

  it("reports a clean failure when a Worker crashes at module evaluation time", () => {
    const outDir = makeTempDir("cf-chunks-crash-");
    writeFileSync(
      path.join(outDir, "index.js"),
      `const require_react = undefined;\nrequire_react();\nexport default {};\n`,
    );

    const res = measureWorkerdStartup({ outDir, runs: 2, warmup: 0 });
    expect(res.ok).toBe(false);
    expect(res.skipped).toBe(false);
    expect(res.error).toMatch(/require_react|not a function/i);
  });

  it("embeds .html text modules and clamps future wrangler.json compatibility_date", () => {
    const outDir = makeTempDir("cf-chunks-text-compat-");
    mkdirSync(path.join(outDir, "assets"), { recursive: true });
    writeFileSync(path.join(outDir, "assets/email.html"), "<h1>Hello</h1>\n");
    writeFileSync(
      path.join(outDir, "wrangler.json"),
      JSON.stringify({ main: "index.js", compatibility_date: "2099-01-01" }),
    );
    writeFileSync(
      path.join(outDir, "index.js"),
      `import html from "./assets/email.html";\nexport default { fetch() { return new Response(html); } };\n`,
    );

    const res = measureWorkerdStartup({ outDir, runs: 2, warmup: 0 });
    expect(res.ok).toBe(true);
    expect(res.moduleCount).toBe(2);
  }, 30_000);
});
