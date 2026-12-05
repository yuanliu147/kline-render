/**
 * 数据集表单的取值与联动规则 —— `static/app.js` 里 updateSourceUI /
 * updateAdjustUI 的移植。
 *
 * 联动：
 * - DuckDB 只支持个股 → 资产类型锁定为「个股」
 * - 指数只支持不复权 → 复权口径锁定为「不复权」
 * - 切到 ETF / 个股时把复权口径重置为后复权 / 前复权（只在资产类型真的变了时）
 */

import type { Adjust, AssetType, DataRequest, Source } from "../types.ts";

export interface FormValues {
  source: Source;
  symbol: string;
  asset_type: AssetType;
  adjust: Adjust;
  start: string;
  end: string;
  until: string;
  warmup_bars: number;
  min_bi_len: number;
  refresh: boolean;
}

function toInputDate(value: Date): string {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 默认区间：初始截止日 = 一年前，初始开始日 = 再往前两年，回放截止日 = 今天。 */
export function defaultValues(): FormValues {
  const today = new Date();
  const end = new Date(today);
  end.setFullYear(end.getFullYear() - 1);
  const start = new Date(end);
  start.setFullYear(start.getFullYear() - 2);
  return {
    source: "duckdb",
    symbol: "600519.SH",
    asset_type: "stock",
    adjust: "qfq",
    start: toInputDate(start),
    end: toInputDate(end),
    until: toInputDate(today),
    warmup_bars: 500,
    min_bi_len: 6,
    refresh: false,
  };
}

/** 应用一次修改并执行联动。 */
export function couple(previous: FormValues, patch: Partial<FormValues>): FormValues {
  const next: FormValues = { ...previous, ...patch };

  if (next.source === "duckdb") {
    next.asset_type = "stock";
  }

  if (next.asset_type === "index") {
    next.adjust = "raw";
  } else if (next.asset_type !== previous.asset_type) {
    if (next.asset_type === "etf") next.adjust = "hfq";
    if (next.asset_type === "stock") next.adjust = "qfq";
  }

  return next;
}

/** 回填最近使用的标的：先切数据源（可能锁定资产类型），再套用资产类型与代码。 */
export function applyRecent(previous: FormValues, item: { source: Source; asset_type: AssetType; symbol: string }): FormValues {
  return couple(couple(previous, { source: item.source }), { asset_type: item.asset_type, symbol: item.symbol });
}

export function toRequest(values: FormValues): DataRequest {
  return {
    source: values.source,
    symbol: values.symbol.trim(),
    asset_type: values.asset_type,
    adjust: values.adjust,
    start: values.start,
    end: values.end,
    until: values.until,
    warmup_bars: values.warmup_bars,
    refresh: values.refresh,
  };
}

export const SOURCE_HINTS: Record<Source, string> = {
  duckdb: "本地个股日线，直接只读查询；指数和 ETF 请切换 Baostock。",
  baostock: "在线获取指定个股、指数或 ETF；相同查询 24 小时内使用本地缓存。",
};
