import assert from "node:assert/strict";
import test from "node:test";
import { cloudflareChunks } from "../src/index.mjs";

const worker = { resolve: { conditions: ["workerd"] } };
const context = { environment: { name: "worker" }, meta: { rolldownVersion: "1.3.4" } };

function configure(options) {
  const plugin = cloudflareChunks(options);
  const envConfig = plugin.configEnvironment("worker", worker, { command: "build" });
  return { plugin, output: envConfig?.build?.rolldownOptions?.output };
}

test("applies entriesAware, includeDependenciesRecursively: false, and optional merge threshold across splitting strategies", () => {
  for (const strategy of ["vendor-split", "adaptive", "adaptive-100k", "per-package"]) {
    const { output } = configure({
      strategy,
      vendorEntriesAware: true,
      vendorEntriesAwareMergeThreshold: 12_000,
    });
    assert.equal(output.strictExecutionOrder, true);
    for (const group of output.codeSplitting.groups.filter(
      (g) => g.debugName !== "cf-inline-assets",
    )) {
      assert.equal(group.entriesAware, true);
      assert.equal(group.includeDependenciesRecursively, false);
      assert.equal(group.entriesAwareMergeThreshold, 12_000);
    }
  }

  const defaultSplit = configure({ strategy: "vendor-split" });
  assert.equal(defaultSplit.output.codeSplitting.groups[0].entriesAware, undefined);
  assert.equal(
    defaultSplit.output.codeSplitting.groups[0].includeDependenciesRecursively,
    undefined,
  );

  // Unsupported strategies warn instead of silently ignoring the option.
  for (const strategy of ["baseline", "monolith"]) {
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (msg) => warnings.push(String(msg));
    try {
      const { plugin, output } = configure({ strategy, vendorEntriesAware: true });
      assert.equal(plugin.outputOptions.call(context, output ?? {}), null);
    } finally {
      console.warn = originalWarn;
    }
    assert.ok(
      warnings.some((w) => w.includes(`Ignoring vendorEntriesAware on strategy "${strategy}"`)),
      `expected warning for strategy ${strategy}, got: ${warnings.join("\n")}`,
    );
  }
});

test("preserves Rolldown default sanitization plus backslashes, composes custom sanitizers, and respects false", () => {
  const { plugin, output } = configure({ strategy: "vendor-split", vendorEntriesAware: true });

  // Default (undefined or true): must keep ALL Rolldown default invalid chars (+, [, ], $, {, }, ;, =, &, ^, `) PLUS `\`.
  for (const existing of [undefined, true]) {
    const modified = plugin.outputOptions.call(context, {
      ...output,
      sanitizeFileName: existing,
    });
    assert.equal(modified.sanitizeFileName("vendor~+page~[slug]~$id"), "vendor~_page~_slug_~_id");
    assert.equal(modified.sanitizeFileName("vendor~a&b=c;d{e}^f`g"), "vendor~a_b_c_d_e__f_g");
    assert.equal(modified.sanitizeFileName("vendor~\\0virtual#route"), "vendor~_0virtual_route");
    assert.equal(modified.sanitizeFileName("vendor~\0virtual"), "vendor~_virtual");
  }

  // Custom function: composes user sanitizer and still removes Workers-unsafe chars.
  const composed = plugin.outputOptions.call(context, {
    ...output,
    sanitizeFileName: (name) => `custom-${name}`,
  });
  assert.equal(
    composed.sanitizeFileName("vendor~\\0virtual#route"),
    "custom-vendor~_0virtual_route",
  );
  assert.equal(composed.sanitizeFileName("vendor~\0virtual"), "custom-vendor~_virtual");

  // Explicit false: respects user opt-out.
  const disabled = plugin.outputOptions.call(context, {
    ...output,
    sanitizeFileName: false,
  });
  assert.equal(disabled?.sanitizeFileName ?? false, false);

  // Non-worker environments remain untouched.
  assert.equal(plugin.outputOptions.call({ environment: { name: "client" } }, output), null);
});

test("keeps vendorEntriesAware under preserveEntrySignatures: strict on Rolldown >= 1.5.0 with strictExecutionOrder: true, and falls back otherwise", () => {
  // Rolldown 1.5.0 + strictExecutionOrder: true -> keep entriesAware, no fallback warning.
  {
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (msg) => warnings.push(String(msg));
    try {
      const { plugin, output } = configure({
        strategy: "adaptive",
        vendorEntriesAware: true,
        strictExecutionOrder: true,
      });
      const ctx15 = { environment: { name: "worker" }, meta: { rolldownVersion: "1.5.0" } };
      plugin.options.call(ctx15, { preserveEntrySignatures: "strict" });
      const modified = plugin.outputOptions.call(ctx15, output);
      const effective = modified ?? output;
      const vendorGroups = effective.codeSplitting.groups.filter(
        (g) => g.debugName !== "cf-inline-assets",
      );
      for (const group of vendorGroups) {
        assert.equal(group.entriesAware, true);
        assert.equal(group.includeDependenciesRecursively, false);
      }
      assert.equal(
        warnings.length,
        0,
        `expected no warning on Rolldown 1.5.0, got: ${warnings.join("\n")}`,
      );
    } finally {
      console.warn = originalWarn;
    }
  }

  // Rolldown 1.5.0 + strictExecutionOrder: false -> still falls back with warning.
  {
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (msg) => warnings.push(String(msg));
    try {
      const { plugin, output } = configure({
        strategy: "adaptive",
        vendorEntriesAware: true,
        strictExecutionOrder: false,
      });
      const ctx15 = { environment: { name: "worker" }, meta: { rolldownVersion: "1.5.0" } };
      plugin.options.call(ctx15, { preserveEntrySignatures: "strict" });
      const modified = plugin.outputOptions.call(ctx15, output);
      const vendorGroups = modified.codeSplitting.groups.filter(
        (g) => g.debugName !== "cf-inline-assets",
      );
      for (const group of vendorGroups) {
        assert.equal(group.entriesAware, undefined);
        assert.equal(group.includeDependenciesRecursively, undefined);
      }
      assert.ok(
        warnings.some((w) => w.includes("requires strictExecutionOrder: true")),
        `expected strictExecutionOrder warning, got: ${warnings.join("\n")}`,
      );
    } finally {
      console.warn = originalWarn;
    }
  }

  // Rolldown 1.4.0 + strictExecutionOrder: true -> still falls back with < 1.5.0 warning.
  {
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (msg) => warnings.push(String(msg));
    try {
      const { plugin, output } = configure({
        strategy: "adaptive",
        vendorEntriesAware: true,
        strictExecutionOrder: true,
      });
      const ctx14 = { environment: { name: "worker" }, meta: { rolldownVersion: "1.4.0" } };
      plugin.options.call(ctx14, { preserveEntrySignatures: "strict" });
      const modified = plugin.outputOptions.call(ctx14, output);
      const vendorGroups = modified.codeSplitting.groups.filter(
        (g) => g.debugName !== "cf-inline-assets",
      );
      for (const group of vendorGroups) {
        assert.equal(group.entriesAware, undefined);
        assert.equal(group.includeDependenciesRecursively, undefined);
      }
      assert.ok(
        warnings.some((w) => w.includes("(< 1.5.0)")),
        `expected < 1.5.0 warning, got: ${warnings.join("\n")}`,
      );
    } finally {
      console.warn = originalWarn;
    }
  }
});
