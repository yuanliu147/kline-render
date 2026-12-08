import { describe, expect, it } from "vitest";
import {
  directionName,
  finiteEntries,
  formatAmount,
  formatPercent,
  formatPrice,
  formatRatio,
  formatTimestamp,
  indicatorValueName,
  symbolDisplay,
  symbolTitle,
} from "../src/utils/format.ts";
import { requiredWarmupBars } from "../src/utils/warmup.ts";
import { parseIndicatorParams } from "../src/utils/indicatorParams.ts";
import { clampStrategyParams } from "../src/utils/strategyParams.ts";
import { applyRecent, couple, dateRangeError, defaultValues, symbolPick, toRequest } from "../src/utils/form.ts";
import { apiErrorMessage } from "../src/utils/apiError.ts";
import { MA_PALETTE, maColor } from "../src/chart/palette.ts";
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

  it("量比格式化为两位小数", () => {
    expect(formatRatio(1.2345)).toBe("1.23");
    expect(formatRatio(0.5)).toBe("0.50");
    expect(formatRatio(null)).toBe("—");
    expect(formatRatio(Number.NaN)).toBe("—");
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

  it("输入框回显在有/无名称时的表现", () => {
    expect(symbolDisplay("贵州茅台", "600519.SH")).toBe("贵州茅台(600519.SH)");
    expect(symbolDisplay(null, "430047.BJ")).toBe("430047.BJ");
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
    const next = applyRecent(previous, { source: "baostock", asset_type: "etf", symbol: "510880.SH", name: "红利ETF" });
    expect(next.source).toBe("baostock");
    expect(next.asset_type).toBe("etf");
    expect(next.symbol).toBe("510880.SH");
    expect(next.symbolLabel).toBe("红利ETF(510880.SH)");
    expect(next.adjust).toBe("hfq");
  });

  it("回填没有名称的旧存档条目时回显退化为代码", () => {
    const next = applyRecent(defaultValues(), { source: "duckdb", asset_type: "stock", symbol: "600519.SH" });
    expect(next.symbolLabel).toBe("600519.SH");
  });

  it("回填 DuckDB 标的时资产类型被强制改回个股", () => {
    const previous = { ...defaultValues(), source: "baostock" as const, asset_type: "etf" as const };
    const next = applyRecent(previous, { source: "duckdb", asset_type: "etf", symbol: "600519.SH" });
    expect(next.asset_type).toBe("stock");
  });

  it("搜索命中个股：保持 DuckDB 与复权口径", () => {
    const previous = defaultValues();
    const next = couple(previous, symbolPick(previous, { symbol: "000001.SZ", asset_type: "stock", name: "平安银行" }));
    expect(next.source).toBe("duckdb");
    expect(next.asset_type).toBe("stock");
    expect(next.adjust).toBe("qfq");
    expect(next.symbol).toBe("000001.SZ");
    expect(next.symbolLabel).toBe("平安银行(000001.SZ)");
  });

  it("搜索命中 ETF / 指数：DuckDB 下自动切到 Baostock 并套用复权规则", () => {
    const previous = defaultValues();
    const etf = couple(previous, symbolPick(previous, { symbol: "510050.SH", asset_type: "etf" }));
    expect(etf.source).toBe("baostock");
    expect(etf.asset_type).toBe("etf");
    expect(etf.adjust).toBe("hfq");

    const index = couple(previous, symbolPick(previous, { symbol: "399001.SZ", asset_type: "index" }));
    expect(index.source).toBe("baostock");
    expect(index.asset_type).toBe("index");
    expect(index.adjust).toBe("raw");
  });

  it("已在 Baostock 时命中 ETF 不改数据源", () => {
    const previous = { ...defaultValues(), source: "baostock" as const };
    expect(symbolPick(previous, { symbol: "510050.SH", asset_type: "etf" }).source).toBeUndefined();
  });

  it("toRequest 去掉代码首尾空白", () => {
    const values = { ...defaultValues(), symbol: "  600519.SH  " };
    expect(toRequest(values).symbol).toBe("600519.SH");
  });
});

describe("日期顺序", () => {
  it("合法区间返回 null", () => {
    expect(dateRangeError({ start: "2020-01-01", end: "2025-12-05", until: "2026-12-05" })).toBeNull();
    expect(dateRangeError({ start: "2025-12-05", end: "2025-12-05", until: "2025-12-05" })).toBeNull();
  });

  it("开始晚于截止时点名两个日期", () => {
    expect(dateRangeError({ start: "2023-12-05", end: "2020-01-01", until: "2026-12-05" })).toBe(
      "初始开始日（2023-12-05）不能晚于初始截止日（2020-01-01）。",
    );
  });

  it("截止晚于数据截止日时点名两个日期", () => {
    expect(dateRangeError({ start: "2020-01-01", end: "2025-12-05", until: "2020-01-01" })).toBe(
      "初始截止日（2025-12-05）不能晚于数据截止日（2020-01-01），可在「计算设置」里调整。",
    );
  });
});

describe("clampStrategyParams", () => {
  const specs = [
    { name: "fast", label: "快线周期", default: 5, min: 2, max: 120, step: 1, kind: "int" as const },
    { name: "slow", label: "慢线周期", default: 20, min: 3, max: 250, step: 1, kind: "int" as const },
    { name: "threshold", label: "阈值", default: 30, min: 0, max: 100, step: 0.5, kind: "float" as const },
  ];

  it("缺失参数用默认值，未声明的参数丢弃", () => {
    expect(clampStrategyParams(specs, { fast: 10, nope: 1 })).toEqual({ fast: 10, slow: 20, threshold: 30 });
  });

  it("越界值夹到区间内", () => {
    expect(clampStrategyParams(specs, { fast: 1, slow: 999 })).toEqual({ fast: 2, slow: 250, threshold: 30 });
  });

  it("非有限值回退默认值", () => {
    expect(clampStrategyParams(specs, { fast: Number.NaN, slow: null, threshold: undefined })).toEqual({
      fast: 5,
      slow: 20,
      threshold: 30,
    });
  });

  it("按 kind 决定取整还是保留小数", () => {
    expect(clampStrategyParams(specs, { fast: 5.6, threshold: 30.5 })).toEqual({ fast: 6, slow: 20, threshold: 30.5 });
  });
});

describe("均线配色", () => {
  it("按周期顺序取色，前四条互不相同", () => {
    expect(maColor(0)).toBe(MA_PALETTE[0]);
    expect(maColor(3)).toBe(MA_PALETTE[3]);
    expect(new Set([0, 1, 2, 3].map(maColor)).size).toBe(4);
  });

  it("超出色板长度后循环，负数也安全", () => {
    expect(maColor(MA_PALETTE.length)).toBe(MA_PALETTE[0]);
    expect(maColor(MA_PALETTE.length + 1)).toBe(MA_PALETTE[1]);
    expect(maColor(-1)).toBe(MA_PALETTE[MA_PALETTE.length - 1]);
  });
});

describe("错误提示", () => {
  it("invalid_request 拼出具体原因而不是只给笼统提示", () => {
    const message = apiErrorMessage(422, {
      code: "invalid_request",
      message: "请求参数不完整或格式错误，请检查输入。",
      details: [{ loc: ["body"], msg: "Value error, 日期范围必须满足 start <= end <= until" }],
    });
    expect(message).toBe(
      "请求参数不完整或格式错误，请检查输入。（日期顺序必须满足：初始开始日 ≤ 初始截止日 ≤ 数据截止日）",
    );
  });

  it("模型级中文错误带上字段名并保留原文", () => {
    const message = apiErrorMessage(422, {
      code: "invalid_request",
      message: "请求参数不完整或格式错误，请检查输入。",
      details: [{ loc: ["body"], msg: "Value error, 无法判断指数交易所，请明确使用 SH 或 SZ 后缀" }],
    });
    expect(message).toContain("无法判断指数交易所，请明确使用 SH 或 SZ 后缀");
  });

  it("字段级错误标出字段", () => {
    const message = apiErrorMessage(422, {
      code: "invalid_request",
      message: "请求参数不完整或格式错误，请检查输入。",
      details: [{ loc: ["body", "warmup_bars"], msg: "Input should be less than or equal to 5000" }],
    });
    expect(message).toContain("指标预热交易日：Input should be less than or equal to 5000");
  });

  it("非信封错误回退状态码", () => {
    expect(apiErrorMessage(410, null)).toBe("请求失败（410）");
    expect(apiErrorMessage(404, {})).toBe("请求失败（404）");
  });
});
