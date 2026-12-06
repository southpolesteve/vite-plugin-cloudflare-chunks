#!/usr/bin/env node
import path from "node:path";
import { measureWorkerdStartup } from "../src/startup-bench.mjs";

const args = process.argv.slice(2);
let outDir = null;
let entryFile;
let runs = 9;
let asJson = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === "--json") {
    asJson = true;
  } else if (a === "--entry" && args[i + 1]) {
    entryFile = args[++i];
  } else if (a === "--runs" && args[i + 1]) {
    runs = Number(args[++i]);
  } else if (a === "-h" || a === "--help") {
    console.log("Usage: cf-chunks-startup <worker-out-dir> [--entry index.js] [--runs 9] [--json]");
    process.exit(0);
  } else if (!a.startsWith("-") && !outDir) {
    outDir = a;
  }
}

if (!outDir) {
  console.error("Usage: cf-chunks-startup <worker-out-dir> [--entry index.js] [--runs 9] [--json]");
  process.exit(1);
}

const result = measureWorkerdStartup({
  outDir: path.resolve(process.cwd(), outDir),
  entryFile,
  runs,
});

if (asJson) {
  console.log(JSON.stringify(result, null, 2));
} else if (result.ok) {
  console.log(
    `[cf-chunks-startup] entry=${result.entryFile} modules=${result.moduleCount} ` +
      `runs=${result.runs} median=${result.medianMs}ms (net +${result.deltaMs}ms vs ${result.emptyMedianMs}ms empty) ` +
      `min=${result.minMs}ms p95=${result.p95Ms}ms` +
      (result.workerdVersion ? ` workerd=${result.workerdVersion}` : ""),
  );
} else {
  console.error(`[cf-chunks-startup] FAILED: ${result.error}`);
}

process.exit(result.ok ? 0 : 1);
