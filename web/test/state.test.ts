/**
 * localStorage 持久化：配置与最近使用。
 *
 * 用一个内存 stub 顶替 localStorage，避免为这两个纯状态模块引入 jsdom。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();

vi.stubGlobal("localStorage", {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
  clear: () => store.clear(),
});

beforeEach(() => {
  store.clear();
  vi.resetModules();
});

async function loadModules() {
  const config = await import("../src/state/config.ts");
  const recent = await import("../src/state/recent.ts");
  return { config, recent };
}

describe("配置持久化", () => {
  it("无存档时用默认值", async () => {
    const { config } = await loadModules();
    expect(config.getConfig()).toEqual(config.DEFAULT_CONFIG);
    expect(config.getConfig().indicators.MA).toBe(true);
    expect(config.getConfig().indicators.BOLL).toBe(false);
    expect(config.getConfig().chan).toEqual({ bis: true, zs: true, fx: false, signals: true });
  });

  it("存档缺字段时用默认值补齐", async () => {
    store.set("kline-render-config", JSON.stringify({ indicators: { BOLL: true }, chan: { fx: true } }));
    const { config } = await loadModules();
    const current = config.getConfig();
    expect(current.indicators.BOLL).toBe(true);
    expect(current.indicators.MA).toBe(true);
    expect(current.chan.fx).toBe(true);
    expect(current.chan.bis).toBe(true);
    expect(current.params.MA.periods).toEqual([5, 10, 20, 60]);
  });

  it("旧存档没有 strategies 键时补空对象", async () => {
    store.set("kline-render-config", JSON.stringify({ chan: { fx: true } }));
    const { config } = await loadModules();
    expect(config.getConfig().strategies).toEqual({});
  });

  it("保留存档里的策略开关与参数", async () => {
    store.set(
      "kline-render-config",
      JSON.stringify({ strategies: { ma_cross: { enabled: true, params: { fast: 3, slow: 30 } } } }),
    );
    const { config } = await loadModules();
    expect(config.getConfig().strategies.ma_cross).toEqual({ enabled: true, params: { fast: 3, slow: 30 } });
  });

  it("坏 JSON 回退到默认配置", async () => {
    store.set("kline-render-config", "{not json");
    const { config } = await loadModules();
    expect(config.getConfig()).toEqual(config.DEFAULT_CONFIG);
  });

  it("setConfig 写入 localStorage", async () => {
    const { config } = await loadModules();
    const next = { ...config.getConfig(), indicators: { ...config.getConfig().indicators, KDJ: true } };
    config.setConfig(next);
    expect(config.getConfig().indicators.KDJ).toBe(true);
    expect(JSON.parse(store.get("kline-render-config") ?? "{}").indicators.KDJ).toBe(true);
  });
});

describe("最近使用持久化", () => {
  it("无存档时为空", async () => {
    const { recent } = await loadModules();
    expect(recent.getRecent()).toEqual([]);
  });

  it("新增条目带名称并置顶去重", async () => {
    const { recent } = await loadModules();
    recent.addRecent({ symbol: "600519.SH", source: "duckdb", asset_type: "stock", name: "贵州茅台" });
    recent.addRecent({ symbol: "000001.SZ", source: "duckdb", asset_type: "stock", name: "平安银行" });
    recent.addRecent({ symbol: "600519.SH", source: "duckdb", asset_type: "stock", name: "贵州茅台" });

    const items = recent.getRecent();
    expect(items.map((item) => item.symbol)).toEqual(["600519.SH", "000001.SZ"]);
    expect(items[0]?.name).toBe("贵州茅台");
    expect(items[0]?.key).toBe("duckdb:600519.SH");
  });

  it("最多保留 5 条", async () => {
    const { recent } = await loadModules();
    for (let i = 1; i <= 8; i += 1) {
      recent.addRecent({
        symbol: `00000${i}.SZ`,
        source: "duckdb",
        asset_type: "stock",
        name: `股票${i}`,
      });
    }
    expect(recent.getRecent()).toHaveLength(5);
    expect(recent.getRecent()[0]?.symbol).toBe("000008.SZ");
  });

  it("旧存档没有 name 字段时仍可用", async () => {
    store.set(
      "kline-render-recent",
      JSON.stringify([{ key: "duckdb:600519.SH", symbol: "600519.SH", source: "duckdb", asset_type: "stock" }]),
    );
    const { recent } = await loadModules();
    expect(recent.getRecent()).toHaveLength(1);
    expect(recent.getRecent()[0]?.name).toBeUndefined();
  });

  it("坏 JSON 或非数组回退为空", async () => {
    store.set("kline-render-recent", "{not json");
    expect((await loadModules()).recent.getRecent()).toEqual([]);

    store.clear();
    store.set("kline-render-recent", JSON.stringify({ nope: true }));
    expect((await loadModules()).recent.getRecent()).toEqual([]);
  });
});
