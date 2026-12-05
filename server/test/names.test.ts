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
