/**
 * `normalizeSymbol` 矩阵 —— 与 `tests/test_providers.py::ModelTests` 保持一致。
 *
 * 这是 `backend/models.py::normalize_symbol` 的 1:1 移植，Node 拥有 DuckDB，
 * 必须自己归一化出 `thscode` 才能跑 SQL，所以无法回避。
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { normalizeSymbol, SymbolError, toBaostockCode } from "../src/lib/symbol.ts";

describe("normalizeSymbol", () => {
  it("接受带交易所前缀/后缀的各种写法", () => {
    const cases: Array<[string, string]> = [
      ["sh.600519", "600519.SH"],
      ["600519.SH", "600519.SH"],
      ["600519-SH", "600519.SH"],
      ["SH600519", "600519.SH"],
      ["sz.000001", "000001.SZ"],
      ["000001.SH", "000001.SH"],
      ["  600519.sh  ", "600519.SH"],
    ];
    for (const [input, expected] of cases) {
      assert.equal(normalizeSymbol(input), expected, input);
    }
  });

  it("显式交易所优先于首位数字推断", () => {
    // 000001 作为股票会推断成 .SZ，但显式写了 .SH 就保持 .SH
    assert.equal(normalizeSymbol("000001", "stock"), "000001.SZ");
    assert.equal(normalizeSymbol("000001.SH", "stock"), "000001.SH");
  });

  it("裸 6 位按资产类型推断交易所", () => {
    assert.equal(normalizeSymbol("000001", "index"), "000001.SH");
    assert.equal(normalizeSymbol("399001", "index"), "399001.SZ");
    assert.equal(normalizeSymbol("159915", "etf"), "159915.SZ");
    assert.equal(normalizeSymbol("510300", "etf"), "510300.SH");
    assert.equal(normalizeSymbol("600519", "stock"), "600519.SH");
    assert.equal(normalizeSymbol("000001", "stock"), "000001.SZ");
    assert.equal(normalizeSymbol("430047", "stock"), "430047.BJ");
    assert.equal(normalizeSymbol("830799", "stock"), "830799.BJ");
  });

  it("拒绝无法识别的输入", () => {
    assert.throws(() => normalizeSymbol("  "), (error: unknown) => {
      assert.ok(error instanceof SymbolError);
      assert.equal(error.message, "证券代码不能为空");
      return true;
    });
    assert.throws(() => normalizeSymbol("贵州茅台"), (error: unknown) => {
      assert.ok(error instanceof SymbolError);
      assert.equal(error.message, "无法识别证券代码，请使用 600519.SH 或 sh.600519 格式");
      return true;
    });
    assert.throws(() => normalizeSymbol("12345"), SymbolError);
    assert.throws(() => normalizeSymbol("600519.XX"), SymbolError);
  });

  it("指数无法判断交易所时报错", () => {
    assert.throws(() => normalizeSymbol("123456", "index"), (error: unknown) => {
      assert.ok(error instanceof SymbolError);
      assert.equal(error.message, "无法判断指数交易所，请明确使用 SH 或 SZ 后缀");
      return true;
    });
  });

  it("首位数字无法判断时报错", () => {
    assert.throws(() => normalizeSymbol("700000", "stock"), (error: unknown) => {
      assert.ok(error instanceof SymbolError);
      assert.equal(error.message, "无法判断证券交易所，请明确使用 SH、SZ 或 BJ 后缀");
      return true;
    });
  });
});

describe("toBaostockCode", () => {
  it("转成 stock_basic 的 key 形态", () => {
    assert.equal(toBaostockCode("600519.SH"), "sh.600519");
    assert.equal(toBaostockCode("000001.SZ"), "sz.000001");
    assert.equal(toBaostockCode("000001.SH"), "sh.000001");
    assert.equal(toBaostockCode("430047.BJ"), "bj.430047");
  });
});
