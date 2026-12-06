import { afterEach, describe, expect, it, vi } from "vitest";
import { cloudflareChunks } from "../src/index.mjs";

const savedEnv = { ...process.env };

afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("CF_CHUNKS_")) delete process.env[key];
  }
  Object.assign(process.env, savedEnv);
  vi.restoreAllMocks();
});

function callConfigEnvironment(
  plugin: ReturnType<typeof cloudflareChunks>,
  name: string,
  config: Record<string, unknown>,
  command: "build" | "serve" = "build",
) {
  const hook = plugin.configEnvironment;
  if (typeof hook !== "function") throw new Error("Expected configEnvironment hook");
  return hook.call({} as never, name, config as never, { command, mode: "production" } as never);
}

describe("cloudflareChunks guardrails", () => {
  it("throws on unknown strategy", () => {
    expect(() => cloudflareChunks({ strategy: "bogus" as never })).toThrow(/Unknown strategy/);
  });

  it("targets workerd server envs and skips client, prerender, build.lib, and dev serve", () => {
    const plugin = cloudflareChunks({ strategy: "adaptive" });

    expect(
      callConfigEnvironment(plugin, "client", {
        resolve: { conditions: ["workerd", "browser"] },
      }),
    ).toBeUndefined();

    expect(
      callConfigEnvironment(plugin, "prerender", {
        resolve: { conditions: ["workerd"] },
      }),
    ).toBeUndefined();

    expect(
      callConfigEnvironment(plugin, "ssr", {
        resolve: { conditions: ["workerd"] },
        build: { lib: { entry: "src/bridge.ts" } },
      }),
    ).toBeUndefined();

    expect(
      callConfigEnvironment(plugin, "worker", { resolve: { conditions: ["workerd"] } }, "serve"),
    ).toBeUndefined();

    const matched = callConfigEnvironment(plugin, "worker", {
      resolve: { conditions: ["workerd"] },
    }) as { build?: { rolldownOptions?: { output?: Record<string, unknown> } } };
    expect(matched?.build?.rolldownOptions?.output?.strictExecutionOrder).toBe(true);
    expect(matched?.build?.rolldownOptions?.output?.codeSplitting).toBeDefined();
  });

  it("respects existing codeSplitting/manualChunks unless override is true", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const plugin = cloudflareChunks({ strategy: "adaptive" });

    const skipped = callConfigEnvironment(plugin, "rsc", {
      resolve: { conditions: ["workerd"] },
      build: { rolldownOptions: { output: { codeSplitting: { groups: [] } } } },
    });
    expect(skipped).toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);

    // Calling again deduplicates the warning per environment
    callConfigEnvironment(plugin, "rsc", {
      resolve: { conditions: ["workerd"] },
      build: { rolldownOptions: { output: { codeSplitting: { groups: [] } } } },
    });
    expect(warn).toHaveBeenCalledTimes(1);

    const forced = cloudflareChunks({ strategy: "adaptive", override: true });
    expect(
      callConfigEnvironment(forced, "rsc", {
        resolve: { conditions: ["workerd"] },
        build: { rolldownOptions: { output: { codeSplitting: { groups: [] } } } },
      }),
    ).toBeDefined();
  });

  it("strips debugName on Rolldown 1.1.x and preserves it on Rolldown >= 1.2", () => {
    const plugin = cloudflareChunks({ strategy: "adaptive" });
    const cfg = callConfigEnvironment(plugin, "worker", {
      resolve: { conditions: ["workerd"] },
    }) as { build: { rolldownOptions: { output: Record<string, unknown> } } };
    const outputOpts = cfg.build.rolldownOptions.output;

    const hook = plugin.outputOptions as unknown as (
      this: { environment?: { name: string }; meta?: { rolldownVersion?: string } },
      opts: Record<string, unknown>,
    ) => Record<string, unknown> | null;

    const v11 = hook.call(
      { environment: { name: "worker" }, meta: { rolldownVersion: "1.1.5" } },
      outputOpts,
    ) as { codeSplitting: { groups: Array<Record<string, unknown>> } };
    expect(v11.codeSplitting.groups[0]).not.toHaveProperty("debugName");

    const v12 = hook.call(
      { environment: { name: "worker" }, meta: { rolldownVersion: "1.2.15" } },
      outputOpts,
    ) as { codeSplitting: { groups: Array<Record<string, unknown>> } };
    expect(v12.codeSplitting.groups.map((g) => g.debugName)).toContain("cf-heavy-hitters");
    expect(v12.codeSplitting.groups.map((g) => g.debugName)).toContain("cf-inline-assets");
  });

  it("clears codeSplitting: false for monolith when multi-entry input is added late", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const plugin = cloudflareChunks({ strategy: "monolith" });
    const cfg = callConfigEnvironment(plugin, "ssr", {
      resolve: { conditions: ["workerd"] },
    }) as { build: { rolldownOptions: { output: Record<string, unknown> } } };

    const optionsHook = plugin.options as unknown as (
      this: { environment?: { name: string } },
      opts: { input?: unknown },
    ) => null;
    optionsHook.call(
      { environment: { name: "ssr" } },
      { input: { entry: "a.js", middleware: "b.js" } },
    );

    const outputHook = plugin.outputOptions as unknown as (
      this: { environment?: { name: string }; meta?: { rolldownVersion?: string } },
      opts: Record<string, unknown>,
    ) => Record<string, unknown> | null;
    const adjusted = outputHook.call(
      { environment: { name: "ssr" }, meta: { rolldownVersion: "1.3.4" } },
      cfg.build.rolldownOptions.output,
    );
    expect(adjusted?.codeSplitting).toBeUndefined();
    expect(warn).toHaveBeenCalled();
  });

  it("errors in generateBundle if any chunk uses an unsupported extension like .cjs", () => {
    const plugin = cloudflareChunks({ strategy: "adaptive", report: false });
    callConfigEnvironment(plugin, "worker", {
      resolve: { conditions: ["workerd"] },
    });

    const errorFn = vi.fn((msg: string) => {
      throw new Error(msg);
    });
    const genHook = plugin.generateBundle as unknown as (
      this: {
        environment?: { name: string; config?: { build?: { write?: boolean } } };
        error: (msg: string) => never;
      },
      opts: Record<string, unknown>,
      bundle: Record<string, unknown>,
    ) => void;

    expect(() =>
      genHook.call(
        {
          environment: { name: "worker", config: { build: { write: true } } },
          error: errorFn as never,
        },
        {},
        {
          "pkg/vendor.cjs": { type: "chunk", fileName: "pkg/vendor.cjs", code: "" },
        },
      ),
    ).toThrow(/unsupported extension/);
  });

  it("skips reporting during build.write === false scan passes", () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const plugin = cloudflareChunks({ strategy: "adaptive", report: true });
    callConfigEnvironment(plugin, "rsc", {
      resolve: { conditions: ["workerd"] },
    });

    const genHook = plugin.generateBundle as unknown as (
      this: {
        environment?: { name: string; config?: { build?: { write?: boolean } } };
        error: (msg: string) => never;
      },
      opts: Record<string, unknown>,
      bundle: Record<string, unknown>,
    ) => void;

    genHook.call(
      {
        environment: { name: "rsc", config: { build: { write: false } } },
        error: () => {
          throw new Error("unexpected");
        },
      },
      {},
      {
        "index.js": {
          type: "chunk",
          fileName: "index.js",
          name: "index",
          isEntry: true,
          code: "export default {}",
        },
      },
    );

    expect(log).not.toHaveBeenCalled();
  });

  it("enables Rolldown experimental.onDemandWrapping when opted in", () => {
    const plugin = cloudflareChunks({ strategy: "adaptive", onDemandWrapping: true });
    const cfg = callConfigEnvironment(plugin, "worker", {
      resolve: { conditions: ["workerd"] },
    }) as {
      build?: { rolldownOptions?: { experimental?: { onDemandWrapping?: boolean } } };
    };
    expect(cfg?.build?.rolldownOptions?.experimental?.onDemandWrapping).toBe(true);
  });

  it("defaults includeVersionInChunkName to false when stableChunkNames is true", () => {
    const stable = cloudflareChunks({ strategy: "adaptive", stableChunkNames: true });
    const cfg = callConfigEnvironment(stable, "worker", {
      resolve: { conditions: ["workerd"] },
    }) as {
      build?: {
        rolldownOptions?: {
          output?: {
            codeSplitting?: {
              groups?: Array<{ debugName?: string; name?: (id: string) => string | null }>;
            };
          };
        };
      };
    };
    const groups = cfg?.build?.rolldownOptions?.output?.codeSplitting?.groups ?? [];
    const heavy = groups.find((g) => g.debugName === "cf-heavy-hitters");
    expect(heavy?.name?.("/repo/node_modules/zod/index.js")).toBe("pkg-zod");
  });

  it("clears inherited output.manualChunks in outputOptions when overriding", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const plugin = cloudflareChunks({ strategy: "monolith", override: true });
    const cfg = callConfigEnvironment(plugin, "worker", {
      resolve: { conditions: ["workerd"] },
    }) as { build: { rolldownOptions: { output: Record<string, unknown> } } };

    const outputHook = plugin.outputOptions as unknown as (
      this: { environment?: { name: string }; meta?: { rolldownVersion?: string } },
      opts: Record<string, unknown>,
    ) => Record<string, unknown> | null;

    const adjusted = outputHook.call(
      { environment: { name: "worker" }, meta: { rolldownVersion: "1.3.4" } },
      {
        ...cfg.build.rolldownOptions.output,
        manualChunks: (id: string) => (id.includes("react") ? "react-vendor" : undefined),
      },
    );
    expect(adjusted).not.toBeNull();
    expect(adjusted).not.toHaveProperty("manualChunks");
    expect(adjusted?.codeSplitting).toBe(false);
    expect(warn).toHaveBeenCalled();
  });
});
