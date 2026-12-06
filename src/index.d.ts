import type { Plugin } from "vite";

export type ChunkStrategy =
  | "baseline"
  | "adaptive"
  | "adaptive-100k"
  | "vendor-split"
  | "per-package"
  | "monolith";

export interface CloudflareChunksOptions {
  /**
   * Chunking strategy to apply to Cloudflare Worker environments.
   * Can also be overridden at build time via `CF_CHUNKS_STRATEGY`.
   *
   * - `"adaptive"` (default): `>= 50 KB` node_modules packages get their own
   *   versioned chunk; remaining node_modules batch into `vendor-rest` (`>= 50 KB`).
   *   Small Workers stay a single monolith automatically.
   * - `"adaptive-100k"`: same as `"adaptive"` with a `100 KB` heavy-hitter threshold.
   * - `"vendor-split"`: 2-chunk split (`index.js` + `vendor` for node_modules).
   * - `"per-package"`: every node_modules package gets its own versioned chunk.
   * - `"baseline"`: collect a report with the project’s existing output settings.
   * - `"monolith"`: `codeSplitting: false` (baseline for A/B comparison).
   */
  strategy?: ChunkStrategy;

  /**
   * Minimum size in bytes for a single node_modules package to become its own
   * chunk under `"adaptive"` (default: `50_000`, or `100_000` for `"adaptive-100k"`).
   * Override via `CF_CHUNKS_HEAVY_MIN_SIZE`.
   */
  heavyHitterMinSize?: number;

  /**
   * Minimum total size in bytes before emitting a `vendor` / `vendor-rest` chunk
   * (default: `20_000`). Override via `CF_CHUNKS_VENDOR_MIN_SIZE`.
   */
  vendorMinSize?: number;

  /**
   * Maximum size in bytes for the `vendor` / `vendor-rest` catch-all chunk
   * (default: `2_000_000`). Override via `CF_CHUNKS_VENDOR_MAX_SIZE`.
   */
  vendorMaxSize?: number;

  /**
   * Group `node_modules` chunks by which Rolldown entries use them and disable
   * recursive dependency pulling (`includeDependenciesRecursively: false`) so
   * app/virtual route loaders stay out of shared vendor chunks. Applies to
   * `vendor-split`, `adaptive`, `adaptive-100k`, and `per-package` (ignored
   * with a warning on `baseline` and `monolith`). Experimental and off by
   * default. Override via `CF_CHUNKS_ENTRIES_AWARE`.
   */
  vendorEntriesAware?: boolean;

  /**
   * Optional Rolldown `entriesAwareMergeThreshold` (in bytes) when
   * `vendorEntriesAware` is enabled. Merges small entry-aware vendor subgroups
   * below this size into their closest entry-set neighbor to curb chunk
   * fragmentation. Override via `CF_CHUNKS_ENTRIES_AWARE_MERGE_THRESHOLD`.
   */
  vendorEntriesAwareMergeThreshold?: number;

  /**
   * Enable Rolldown's `output.strictExecutionOrder` to prevent silent top-level
   * initialization-order inversions when splitting packages (default: `true`).
   * Override via `CF_CHUNKS_STRICT_EXECUTION_ORDER` (`0`/`false` or `1`/`true`).
   */
  strictExecutionOrder?: boolean;

  /**
   * Include the package version from `package.json` in package chunk names
   * (e.g. `pkg-zod-v4.6.7`). Prevents collisions when multiple versions of the
   * same package are bundled (default: `true`).
   */
  /**
   * Include the package version in `pkg-<name>-v<version>` chunk names.
   * Defaults to `true` for hashed chunk names and `false` when `stableChunkNames: true`
   * (avoiding version-bump import cascades across importers).
   * Override via `CF_CHUNKS_INCLUDE_VERSION=0|1`.
   */
  includeVersionInChunkName?: boolean;
  /**
   * Enable Rolldown's `experimental.onDemandWrapping` alongside `strictExecutionOrder: true`
   * to replace wrap-all `__esmMin` with hazard-derived selective wrapping (default: `false`).
   * Override via `CF_CHUNKS_ON_DEMAND_WRAPPING=1`.
   */
  onDemandWrapping?: boolean;
  /**
   * Split large Vite `?inline` and `?raw` leaf assets (>= `vendorMinSize`) into
   * their own per-asset cached chunks so app edits don't invalidate embedded fonts,
   * images, or templates (default: `true`).
   * Override via `CF_CHUNKS_SPLIT_INLINE_ASSETS=0|1`.
   */
  splitInlineAssets?: boolean;
  /**
   * Additional Rolldown `codeSplitting.groups` entries prepended ahead of the
   * strategy's built-in groups (e.g. for large generated data tables or stable
   * workspace packages outside `node_modules`). Ignored on `"baseline"` and
   * `"monolith"`.
   */
  extraGroups?: Array<Record<string, unknown>>;

  /**
   * Subdirectory inside the Worker output directory for emitted chunks
   * (default: `"pkg"`). Set to `""` for flat output.
   */
  chunkDir?: string;

  /**
   * Derive Worker chunk paths from their module identities instead of content
   * hashes (facade chunks hash their normalized `facadeModuleId`; shared
   * chunks hash their chunk name and normalized `moduleIds`). Experimental and
   * off by default; ignored with a warning on `baseline`. Override via
   * `CF_CHUNKS_STABLE_NAMES`.
   */
  stableChunkNames?: boolean;

  /**
   * Explicit list of Vite environment names to target. When omitted, all
   * non-client environments whose `resolve.conditions` include `"workerd"` are targeted.
   */
  environments?: string[];

  /**
   * Override existing `rolldownOptions.output.codeSplitting` or `manualChunks`
   * if already set in the user's Vite config (default: `false`, automatically
   * `true` when `CF_CHUNKS_STRATEGY` is set).
   */
  override?: boolean;

  /**
   * Write JSON build reports to `reportDir` and print a compact summary on build
   * (default: `true`). Override via `CF_CHUNKS_REPORT`.
   */
  report?: boolean;

  /**
   * Directory (relative to Vite root) where JSON build reports are written
   * (default: `".cloudflare/chunk-report"`).
   */
  reportDir?: string;
  /**
   * Measure cold `workerd` startup + ES module evaluation time in `closeBundle`
   * and record results in the JSON report (default: `false`).
   * Override via `CF_CHUNKS_BENCH_STARTUP=1`. Requires `workerd` to be installed.
   */
  benchmarkStartup?: boolean;
  /**
   * Number of cold `workerd` runs per strategy when `benchmarkStartup` is enabled
   * (default: `9`). Override via `CF_CHUNKS_STARTUP_RUNS`.
   */
  startupRuns?: number;

  /**
   * Save a named benchmark case. Each edit is compared to the reference for
   * the same environment and strategy. Override via CF_CHUNKS_CASE.
   */
  benchmarkCase?: "reference" | "no-op" | "entry-edit" | "route-edit" | "dependency-update";
}

export declare function cloudflareChunks(options?: CloudflareChunksOptions): Plugin;

export interface WorkerdStartupResult {
  ok: boolean;
  skipped: boolean;
  error: string | null;
  workerdVersion: string | null;
  entryFile?: string;
  moduleCount?: number;
  runs: number;
  emptyMedianMs: number | null;
  medianMs: number | null;
  deltaMs: number | null;
  minMs: number | null;
  p95Ms: number | null;
}

export interface MeasureWorkerdStartupOptions {
  outDir: string;
  entryFile?: string;
  cwd?: string;
  runs?: number;
  warmup?: number;
  compatibilityDate?: string;
  compatibilityFlags?: string[];
  emptyBaselineMs?: number;
}

export function resolveWorkerd(cwd?: string): {
  bin: string;
  compatibilityDate: string;
  version: string | null;
} | null;

export function measureWorkerdStartup(options: MeasureWorkerdStartupOptions): WorkerdStartupResult;

export default cloudflareChunks;
