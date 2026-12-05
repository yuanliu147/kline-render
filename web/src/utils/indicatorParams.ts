/**
 * 指标参数校验 —— `static/app.js::saveIndicatorParams` 的原样移植。
 *
 * 抽成纯函数（不依赖 antd / DOM），便于单测。
 */

import type { IndicatorParams } from "../types.ts";

export interface IndicatorParamsInput {
  ma: string;
  bollN: number;
  bollP: number;
  macdFast: number;
  macdSlow: number;
  macdSignal: number;
  kdjN: number;
  kdjM1: number;
  kdjM2: number;
  rsiN: number;
}

/** 校验并转换成 IndicatorParams；失败时抛 Error，消息与旧版一致。 */
export function parseIndicatorParams(input: IndicatorParamsInput): IndicatorParams {
  const periods = input.ma
    .split(/[,，\s]+/)
    .filter(Boolean)
    .map(Number);
  if (!periods.length || periods.some((n) => !Number.isInteger(n) || n < 2 || n > 500)) {
    throw new Error("均线周期需为 2–500 的整数。");
  }

  const next: IndicatorParams = {
    MA: { periods: [...new Set(periods)].sort((a, b) => a - b) },
    BOLL: { n: Number(input.bollN), p: Number(input.bollP) },
    MACD: { fast: Number(input.macdFast), slow: Number(input.macdSlow), signal: Number(input.macdSignal) },
    KDJ: { n: Number(input.kdjN), m1: Number(input.kdjM1), m2: Number(input.kdjM2) },
    RSI: { n: Number(input.rsiN) },
  };

  if (next.MACD.fast >= next.MACD.slow) {
    throw new Error("MACD 快线周期必须小于慢线周期。");
  }

  for (const group of Object.values(next)) {
    for (const [key, value] of Object.entries(group as Record<string, unknown>)) {
      if (key !== "periods" && (typeof value !== "number" || !Number.isFinite(value) || value <= 0)) {
        throw new Error("指标参数必须为正数。");
      }
    }
  }
  return next;
}
