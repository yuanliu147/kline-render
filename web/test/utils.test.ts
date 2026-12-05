import { describe, expect, it } from "vitest";
import {
  directionName,
  finiteEntries,
  formatAmount,
  formatPercent,
  formatPrice,
  formatTimestamp,
  indicatorValueName,
  symbolTitle,
} from "../src/utils/format.ts";
import { requiredWarmupBars } from "../src/utils/warmup.ts";
import { parseIndicatorParams } from "../src/utils/indicatorParams.ts";
import { applyRecent, couple, defaultValues, toRequest } from "../src/utils/form.ts";
import { DEFAULT_CONFIG } from "../src/state/config.ts";

describe("format", () => {
  it("价格保留 2–4 位小数", () => {
    expect(formatPrice(1367.7687)).toBe("1,367.7687");
    expect(formatPrice(1.5)).toBe("1.50");
    expect(formatPrice(null)).toBe("—");
    expect(formatPrice(Number.NaN)).toBe("—");
  });

  it("百分比按比值放大 100 倍", () => {
    expect(formatPercent(0.0042)).toBe("0.42%");
    expect(formatPercent(null)).toBe("—");
  });

  it("成交额按万/亿折算", () => {
    expect(formatAmount(2540200)).toBe("254.02 万");
    expect(formatAmount(3623000000)).toBe("36.23 亿");
    expect(formatAmount(999)).toBe("999");
    expect(formatAmount(undefined)).toBe("—");
  });

  it("时间戳按上海时区格式化", () => {
    expect(formatTimestamp(1709510400000)).toMatch(/2024/);
    expect(formatTimestamp(null)).toBe("—");
  });

  it("方向与指标 key 翻译", () => {
    expect(directionName("Up")).toBe("向上");
    expect(directionName("Down")).toBe("向下");
    expect(indicatorValueName({ name: "MA", params: [5, 10, 20, 60], values: {} }, "ma1")).toBe("均线5");
    expect(indicatorValueName({ name: "MA", params: [5, 10, 20, 60], values: {} }, "ma4")).toBe("均线60");
    expect(indicatorValueName({ name: "VOL", params: [5, 10], values: {} }, "ma2")).toBe("均量10");
    expect(indicatorValueName({ name: "BOLL", params: [20, 2], values: {} }, "up")).toBe("上轨");
    expect(indicatorValueName({ name: "RSI", params: [14], values: {} }, "rsi1")).toBe("RSI14");
  });

  it("过滤非有限数值", () => {
    expect(finiteEntries({ a: 1, b: undefined, c: Number.NaN, d: 2 })).toEqual([
      ["a", 1],
      ["d", 2],
    ]);
  });

  it("标题在有/无名称时的表现", () => {
    expect(symbolTitle("贵州茅台", "600519.SH")).toBe("贵州茅台 600519.SH");
    expect(symbolTitle(null, "430047.BJ")).toBe("430047.BJ");
  });
});

describe("requiredWarmupBars", () => {
  it("默认配置下至少 500", () => {
    expect(requiredWarmupBars(DEFAULT_CONFIG)).toBe(500);
  });

  it("长周期指标会抬高预热根数", () => {
    const config = {
      ...DEFAULT_CONFIG,
      indicators: { ...DEFAULT_CONFIG.indicators, MA: true },
      params: { ...DEFAULT_CONFIG.params, MA: { periods: [5, 10, 20, 250] } },
    };
    // max(500, ceil(250 * 3 / 10) * 10) = max(500, 750) = 750
    expect(requiredWarmupBars(config)).toBe(750);

    const longer = { ...config, params: { ...config.params, MA: { periods: [5, 2000] } } };
    // max(500, ceil(2000 * 3 / 10) * 10) = 6000
    expect(requiredWarmupBars(longer)).toBe(6000);
  });

  it("未启用的指标不参与计算", () => {
    const config = {
      ...DEFAULT_CONFIG,
      indicators: { ...DEFAULT_CONFIG.indicators, MA: false },
      params: { ...DEFAULT_CONFIG.params, MA: { periods: [2000] } },
    };
    expect(requiredWarmupBars(config)).toBe(500);
  });
});

describe("parseIndicatorParams", () => {
  const base = {
    ma: "5,10,20,60",
    bollN: 20,
    bollP: 2,
    macdFast: 12,
    macdSlow: 26,
    macdSignal: 9,
    kdjN: 9,
    kdjM1: 3,
    kdjM2: 3,
    rsiN: 14,
  };

  it("去重并升序排列均线周期", () => {
    expect(parseIndicatorParams({ ...base, ma: "60, 5,5,10" }).MA.periods).toEqual([5, 10, 60]);
  });

  it("支持中文逗号与空白分隔", () => {
    expect(parseIndicatorParams({ ...base, ma: "5，10 20" }).MA.periods).toEqual([5, 10, 20]);
  });

  it("拒绝非法均线周期", () => {
    expect(() => parseIndicatorParams({ ...base, ma: "" })).toThrow("均线周期需为 2–500 的整数。");
    expect(() => parseIndicatorParams({ ...base, ma: "1,5" })).toThrow("均线周期需为 2–500 的整数。");
    expect(() => parseIndicatorParams({ ...base, ma: "5,501" })).toThrow("均线周期需为 2–500 的整数。");
    expect(() => parseIndicatorParams({ ...base, ma: "5.5" })).toThrow("均线周期需为 2–500 的整数。");
  });

  it("MACD 快线必须小于慢线", () => {
    expect(() => parseIndicatorParams({ ...base, macdFast: 26, macdSlow: 12 })).toThrow(
      "MACD 快线周期必须小于慢线周期。",
    );
  });

  it("其余参数必须为正数", () => {
    expect(() => parseIndicatorParams({ ...base, rsiN: 0 })).toThrow("指标参数必须为正数。");
    expect(() => parseIndicatorParams({ ...base, bollP: -1 })).toThrow("指标参数必须为正数。");
  });
});

describe("表单联动", () => {
  it("默认区间：初始截止日一年前，开始日再往前两年", () => {
    const values = defaultValues();
    expect(values.symbol).toBe("600519.SH");
    expect(values.source).toBe("duckdb");
    expect(values.asset_type).toBe("stock");
    expect(values.adjust).toBe("qfq");
    expect(values.warmup_bars).toBe(500);
    expect(values.min_bi_len).toBe(6);
    expect(values.start < values.end && values.end < values.until).toBe(true);
  });

  it("DuckDB 锁定资产类型为个股", () => {
    const previous = { ...defaultValues(), source: "baostock" as const, asset_type: "etf" as const };
    expect(couple(previous, { source: "duckdb" }).asset_type).toBe("stock");
  });

  it("指数锁定复权口径为不复权", () => {
    const previous = { ...defaultValues(), source: "baostock" as const };
    expect(couple(previous, { asset_type: "index" }).adjust).toBe("raw");
  });

  it("切到 ETF / 个股时重置复权口径", () => {
    const stock = { ...defaultValues(), source: "baostock" as const, asset_type: "stock" as const };
    expect(couple(stock, { asset_type: "etf" }).adjust).toBe("hfq");
    const etf = { ...stock, asset_type: "etf" as const };
    expect(couple(etf, { asset_type: "stock" }).adjust).toBe("qfq");
  });

  it("资产类型未变时不动复权口径", () => {
    const stock = { ...defaultValues(), source: "baostock" as const, asset_type: "stock" as const, adjust: "hfq" as const };
    expect(couple(stock, { symbol: "000001.SZ" }).adjust).toBe("hfq");
  });

  it("回填最近标的：先切数据源再套资产类型", () => {
    const previous = defaultValues();
    const next = applyRecent(previous, { source: "baostock", asset_type: "etf", symbol: "510880.SH" });
    expect(next.source).toBe("baostock");
    expect(next.asset_type).toBe("etf");
    expect(next.symbol).toBe("510880.SH");
    expect(next.adjust).toBe("hfq");
  });

  it("回填 DuckDB 标的时资产类型被强制改回个股", () => {
    const previous = { ...defaultValues(), source: "baostock" as const, asset_type: "etf" as const };
    const next = applyRecent(previous, { source: "duckdb", asset_type: "etf", symbol: "600519.SH" });
    expect(next.asset_type).toBe("stock");
  });

  it("toRequest 去掉代码首尾空白", () => {
    const values = { ...defaultValues(), symbol: "  600519.SH  " };
    expect(toRequest(values).symbol).toBe("600519.SH");
  });
});
