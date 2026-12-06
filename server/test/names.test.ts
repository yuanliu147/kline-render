/**
 * 股票名称查询 —— 读本地 baostock SQLite 的 `stock_basic.code_name`。
 *
 * 关键点：交易所后缀是 key 的一部分，`000001.SH`（上证综合指数）与
 * `000001.SZ`（平安银行）是两行。
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { describe, it } from "node:test";
import { loadConfig } from "../src/config.ts";
import { createNamesClient } from "../src/lib/names.ts";

const config = loadConfig();
const available = existsSync(config.namesDbPath);

describe("股票名称", { skip: available ? false : `名称库不存在：${config.namesDbPath}` }, () => {
  const warnings: string[] = [];
  const names = createNamesClient(config.namesDbPath, (message) => warnings.push(message));

  it("载入全部记录且无告警", () => {
    assert.deepEqual(warnings, []);
    assert.ok(names.size() > 9000, `只载入 ${names.size()} 条`);
  });

  it("按交易所区分同名代码", () => {
    assert.equal(names.lookup("600519.SH"), "贵州茅台");
    assert.equal(names.lookup("000001.SH"), "上证综合指数");
    assert.equal(names.lookup("000001.SZ"), "平安银行");
    assert.equal(names.lookup("510880.SH"), "华泰柏瑞上证红利ETF");
  });

  it("未收录的代码返回 null", () => {
    // stock_basic 里没有 bj.* 记录
    assert.equal(names.lookup("430047.BJ"), null);
    assert.equal(names.lookup("999999.SH"), null);
  });
});

describe("证券搜索", { skip: available ? false : `名称库不存在：${config.namesDbPath}` }, () => {
  const searched = createNamesClient(config.namesDbPath, () => {});

  it("按名称命中，精确名称优先", () => {
    const result = searched.search("茅台");
    assert.equal(result.total, 1);
    assert.deepEqual(result.items[0], {
      symbol: "600519.SH",
      code: "600519",
      name: "贵州茅台",
      asset_type: "stock",
      status: "listed",
    });
  });

  it("代码的四种写法都命中同一条", () => {
    for (const query of ["600519", "600519.SH", "sh.600519", "SH600519"]) {
      assert.equal(searched.search(query).items[0]?.symbol, "600519.SH", query);
    }
  });

  it("指数与 ETF 也带资产类型", () => {
    const index = searched.search("399001").items[0];
    assert.equal(index?.symbol, "399001.SZ");
    assert.equal(index?.asset_type, "index");
    assert.equal(index?.name, "深证成份指数(价格)");

    const etf = searched.search("510050").items[0];
    assert.equal(etf?.symbol, "510050.SH");
    assert.equal(etf?.asset_type, "etf");
  });

  it("退市标的仍可搜索但标记为 delisted，且排在在市之后", () => {
    const hit = searched.search("600001").items[0];
    assert.equal(hit?.name, "邯郸钢铁");
    assert.equal(hit?.status, "delisted");

    // 60000x 共 10 条：6 条在市 + 4 条退市，默认 limit 20 能全部拿到
    const prefix = searched.search("60000");
    const firstDelisted = prefix.items.findIndex((item) => item.status === "delisted");
    assert.ok(firstDelisted > 0, "在市标的应排在退市标的前面");
    assert.ok(
      prefix.items.slice(firstDelisted).every((item) => item.status === "delisted"),
      "退市标的不应夹在在市标的中间",
    );
  });

  it("可转债等不支持的类型不进搜索", () => {
    assert.equal(searched.search("100001").total, 0);
  });

  it("limit 截断条目但 total 反映全部命中，且钳制在 1–50", () => {
    const result = searched.search("银行", 5);
    assert.ok(result.total > 5);
    assert.equal(result.items.length, 5);
    assert.equal(searched.search("银行", 999).items.length, 50);
    assert.equal(searched.search("银行", 0).items.length, 1);
  });

  it("空关键字返回空结果", () => {
    assert.deepEqual(searched.search("   "), { total: 0, items: [] });
  });
});

describe("名称库不可用时降级", () => {
  it("返回 null 且只告警一次，不抛异常", () => {
    const warnings: string[] = [];
    const names = createNamesClient("/nonexistent/baostock.db", (message) => warnings.push(message));
    assert.equal(names.size(), 0);
    assert.equal(names.lookup("600519.SH"), null);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0] ?? "", /股票名称库不可用/);
  });
});
