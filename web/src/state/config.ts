/**
 * 图表配置（指标开关 / 缠论图层 / 指标参数），持久化到 localStorage。
 *
 * key 与合并语义和 `static/app.js` 完全一致：`kline-render-config`，
 * 各子对象用默认值兜底，坏 JSON 回退到默认配置。
 */

import { useSyncExternalStore } from "react";
import type { ChartConfig } from "../types.ts";

const STORAGE_KEY = "kline-render-config";

export const DEFAULT_CONFIG: ChartConfig = {
  indicators: { MA: true, BOLL: false, VOL: true, MACD: true, KDJ: false, RSI: false },
  chan: { bis: true, zs: true, fx: false, signals: true },
  params: {
    MA: { periods: [5, 10, 20, 60] },
    BOLL: { n: 20, p: 2 },
    MACD: { fast: 12, slow: 26, signal: 9 },
    KDJ: { n: 9, m1: 3, m2: 3 },
    RSI: { n: 14 },
  },
  strategies: {},
};

function clone(value: ChartConfig): ChartConfig {
  return structuredClone(value);
}

function load(): ChartConfig {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null") as Partial<ChartConfig> | null;
    if (!saved) return clone(DEFAULT_CONFIG);
    return {
      indicators: { ...DEFAULT_CONFIG.indicators, ...saved.indicators },
      chan: { ...DEFAULT_CONFIG.chan, ...saved.chan },
      params: { ...DEFAULT_CONFIG.params, ...saved.params },
      // 旧存档没有 strategies 键；策略清单来自服务端，缺失即全部关闭
      strategies: { ...DEFAULT_CONFIG.strategies, ...saved.strategies },
    };
  } catch {
    return clone(DEFAULT_CONFIG);
  }
}

let current = load();
const listeners = new Set<() => void>();

export function getConfig(): ChartConfig {
  return current;
}

export function setConfig(next: ChartConfig): void {
  current = next;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 隐私模式下 localStorage 可能抛异常；配置仍然在内存里生效
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useConfig(): ChartConfig {
  return useSyncExternalStore(subscribe, getConfig, getConfig);
}
