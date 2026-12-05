/** 启动引导：读配置 → 起侧车 → 连 DuckDB → 载入名称 → 建应用 → 监听。 */

import { buildApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createDuckDBClient } from "./lib/duckdb.ts";
import { log, setLogLevel } from "./lib/logger.ts";
import { createNamesClient } from "./lib/names.ts";
import { DatasetRegistry } from "./lib/registry.ts";
import { SidecarClient } from "./lib/sidecar.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  setLogLevel(config.logLevel);

  const sidecar = new SidecarClient({
    python: config.python,
    cwd: config.repoRoot,
    startupTimeoutMs: config.sidecarStartupTimeoutMs,
    timeoutMs: config.sidecarTimeoutMs,
  });

  // 侧车起不来不算致命：服务照常监听，/api/* 返回 500 SIDECAR_UNAVAILABLE
  try {
    await sidecar.start();
    log.info("Python 侧车已就绪");
  } catch (error) {
    log.error("Python 侧车启动失败，服务将以受限模式运行", { error: String(error) });
  }

  const duckdb = await createDuckDBClient(config.duckdbPath);
  const names = createNamesClient(config.namesDbPath, (message) => log.warn(message));
  const registry = new DatasetRegistry(config.datasetCache);

  log.info("股票名称库已载入", { rows: names.size() });

  const app = await buildApp({ config, sidecar, duckdb, names, registry });

  const shutdown = async (signal: string): Promise<void> => {
    log.info("收到退出信号", { signal });
    try {
      await app.close();
    } catch (error) {
      log.error("关闭 HTTP 服务失败", { error: String(error) });
    }
    duckdb.close();
    await sidecar.stop();
    process.exit(0);
  };

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => void shutdown(signal));
  }
  // 兜底：任何退出路径都要杀掉侧车，避免孤儿进程
  process.on("exit", () => sidecar.killNow());

  await app.listen({ host: config.host, port: config.port });
  log.info("服务已启动", {
    url: `http://${config.host}:${config.port}`,
    staticMode: config.staticMode,
  });
}

main().catch((error: unknown) => {
  log.error("启动失败", { error: String(error), stack: (error as Error)?.stack });
  process.exit(1);
});
