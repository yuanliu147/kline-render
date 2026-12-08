/** 展示层格式化与文案表 —— 与 `static/app.js` 逐字一致。 */

import type { AssetType, IndicatorName, IndicatorReadout, Source, Adjust } from "../types.ts";

export const SOURCE_NAMES: Record<Source, string> = { duckdb: "DuckDB", baostock: "Baostock" };
export const ASSET_NAMES: Record<AssetType, string> = { stock: "个股", index: "指数", etf: "ETF" };
export const ADJUST_NAMES: Record<Adjust, string> = { qfq: "前复权", hfq: "后复权", raw: "不复权" };
export const INDICATOR_NAMES: Record<IndicatorName, string> = {
  MA: "均线",
  BOLL: "布林线",
  VOL: "成交量",
  MACD: "MACD",
  KDJ: "KDJ",
  RSI: "RSI",
};

const VALUE_NAMES: Record<string, string> = {
  up: "上轨",
  mid: "中轨",
  dn: "下轨",
  dif: "DIF",
  dea: "DEA",
  macd: "MACD",
  k: "K",
  d: "D",
  j: "J",
  volume: "成交量",
  turnover: "成交额",
};

export function assetName(asset: AssetType): string {
  return ASSET_NAMES[asset] ?? asset;
}

export function directionName(direction: string): string {
  return direction === "Up" ? "向上" : direction === "Down" ? "向下" : direction;
}

export function formatPrice(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value)
    ? value.toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 4 })
    : "—";
}

export function formatPercent(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? `${(value * 100).toFixed(2)}%` : "—";
}

export function formatAmount(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  if (Math.abs(value) >= 1e8) return `${(value / 1e8).toFixed(2)} 亿`;
  if (Math.abs(value) >= 1e4) return `${(value / 1e4).toFixed(2)} 万`;
  return value.toLocaleString("zh-CN", { maximumFractionDigits: 0 });
}

/** 量比等无量纲比值：保留两位小数，缺失时显示 —。 */
export function formatRatio(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) ? value.toFixed(2) : "—";
}

export function formatTimestamp(timestamp: number | null | undefined): string {
  if (!timestamp) return "—";
  return new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(timestamp));
}

/** 把 klinecharts 的指标结果 key 翻译成中文标签。 */
export function indicatorValueName(indicator: IndicatorReadout, key: string): string {
  const known = VALUE_NAMES[key];
  if (known) return known;

  const ma = /^ma(\d+)$/i.exec(key);
  if (ma) {
    const period = indicator.params[Number(ma[1]) - 1] ?? ma[1];
    return indicator.name === "VOL" ? `均量${period}` : `均线${period}`;
  }

  const rsi = /^rsi(\d+)$/i.exec(key);
  if (rsi) return `RSI${indicator.params[Number(rsi[1]) - 1] ?? rsi[1]}`;

  return key.toUpperCase();
}

/** 过滤出有限数值，用于指标读数。 */
export function finiteEntries(values: Record<string, number | undefined>): Array<[string, number]> {
  return Object.entries(values).filter(
    (entry): entry is [string, number] => typeof entry[1] === "number" && Number.isFinite(entry[1]),
  );
}

/** 标题：有名称时显示「名称 代码」，否则只显示代码。 */
export function symbolTitle(name: string | null | undefined, symbol: string): string {
  return name ? `${name} ${symbol}` : symbol;
}

/** 输入框回显：有名称时显示「名称(代码)」，否则只显示代码。 */
export function symbolDisplay(name: string | null | undefined, symbol: string): string {
  return name ? `${name}(${symbol})` : symbol;
}
