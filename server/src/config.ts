/** 环境变量与默认值。 */

import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";

export type StaticMode = "dist" | "legacy";

export interface Config {
  repoRoot: string;
  host: string;
  port: number;
  duckdbPath: string;
  namesDbPath: string;
  python: string;
  cacheDir: string;
  webDist: string;
  legacyStatic: string;
  staticMode: StaticMode;
  datasetCache: number;
  sidecarStartupTimeoutMs: number;
  sidecarTimeoutMs: number;
  enableHealth: boolean;
  logLevel: string;
}

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

function readInt(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    repoRoot: REPO_ROOT,
    host: env.KLINE_HOST ?? "127.0.0.1",
    port: readInt(env.KLINE_PORT, 8000),
    // 默认按当前用户家目录解析，不写死某台机器的用户名
    duckdbPath:
      env.KLINE_DUCKDB_PATH ??
      path.join(homedir(), "Library", "Application Support", "hithink-finance", "data", "market.duckdb"),
    namesDbPath:
      env.KLINE_NAMES_DB_PATH ?? path.join(homedir(), "WorkSpace", "baostock_data", "data", "baostock.db"),
    python: env.KLINE_PYTHON ?? path.join(REPO_ROOT, ".venv", "bin", "python"),
    // 必须显式传给侧车：providers 内部基于 __file__ 的相对路径会解析成 sidecar/.cache
    cacheDir: env.KLINE_CACHE_DIR ?? path.join(REPO_ROOT, ".cache", "baostock"),
    webDist: env.KLINE_WEB_DIST ?? path.join(REPO_ROOT, "web", "dist"),
    legacyStatic: path.join(REPO_ROOT, "static"),
    staticMode: env.KLINE_STATIC_MODE === "legacy" ? "legacy" : "dist",
    datasetCache: readInt(env.KLINE_DATASET_CACHE, 20),
    sidecarStartupTimeoutMs: readInt(env.KLINE_SIDECAR_STARTUP_TIMEOUT_MS, 20_000),
    sidecarTimeoutMs: readInt(env.KLINE_SIDECAR_TIMEOUT_MS, 45_000),
    enableHealth: env.KLINE_ENABLE_HEALTH === "1",
    logLevel: env.KLINE_LOG_LEVEL ?? "info",
  };
}
