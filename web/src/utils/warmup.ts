/**
 * 指标预热根数 —— `static/app.js::requiredWarmupBars` 的原样移植。
 *
 * 客户端指标需要足够的历史 K 线才能算出和图上一致的值；参数变长时
 * 必须重新加载数据集（后端只负责吐 OHLCV，指标全在浏览器里算）。
 */

import type { ChartConfig } from "../types.ts";

export function requiredWarmupBars(config: ChartConfig): number {
  let longest = 60;
  for (const [name, enabled] of Object.entries(config.indicators)) {
    if (!enabled) continue;
    const params = config.params[name as keyof ChartConfig["params"]];
    if (!params) continue;
    const values = name === "MA" ? (params as { periods: number[] }).periods : Object.values(params);
    for (const value of values) {
      if (typeof value === "number") longest = Math.max(longest, value);
    }
  }
  return Math.max(500, Math.ceil((longest * 3) / 10) * 10);
}
