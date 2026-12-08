/**
 * 校验层 —— 对齐 Pydantic v2 / FastAPI 的错误形状。
 *
 * 期望值全部来自对旧 FastAPI 服务的实测探测，不是猜的。
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { RequestValidationError } from "../src/lib/errors.ts";
import { parseJsonBody, validateDataRequest, validateReplayRequest, validateStrategyReplayRequest } from "../src/lib/validate.ts";

const BASE = {
  source: "duckdb",
  symbol: "600519.SH",
  asset_type: "stock",
  adjust: "qfq",
  start: "2024-01-01",
  end: "2024-01-20",
  until: "2024-03-20",
  warmup_bars: 0,
  refresh: false,
};

function detailsOf(fn: () => unknown): Array<{ loc: Array<string | number>; msg: string }> {
  try {
    fn();
  } catch (error) {
    assert.ok(error instanceof RequestValidationError, `期望 RequestValidationError，实际 ${String(error)}`);
    return error.details as Array<{ loc: Array<string | number>; msg: string }>;
  }
  assert.fail("期望抛出 RequestValidationError");
}

describe("validateDataRequest 字段级错误", () => {
  it("缺字段", () => {
    const { source: _omit, ...rest } = BASE;
    assert.deepEqual(detailsOf(() => validateDataRequest(rest)), [
      { loc: ["body", "source"], msg: "Field required" },
    ]);
  });

  it("非法枚举", () => {
    assert.deepEqual(detailsOf(() => validateDataRequest({ ...BASE, source: "unknown" })), [
      { loc: ["body", "source"], msg: "Input should be 'duckdb' or 'baostock'" },
    ]);
  });

  it("整数无法解析", () => {
    assert.deepEqual(detailsOf(() => validateDataRequest({ ...BASE, warmup_bars: "abc" })), [
      { loc: ["body", "warmup_bars"], msg: "Input should be a valid integer, unable to parse string as an integer" },
    ]);
  });

  it("整数区间越界", () => {
    assert.deepEqual(detailsOf(() => validateDataRequest({ ...BASE, warmup_bars: -1 })), [
      { loc: ["body", "warmup_bars"], msg: "Input should be greater than or equal to 0" },
    ]);
    assert.deepEqual(detailsOf(() => validateDataRequest({ ...BASE, warmup_bars: 5001 })), [
      { loc: ["body", "warmup_bars"], msg: "Input should be less than or equal to 5000" },
    ]);
  });

  it("非法日期", () => {
    assert.deepEqual(detailsOf(() => validateDataRequest({ ...BASE, start: "2024-13-45" })), [
      {
        loc: ["body", "start"],
        msg: "Input should be a valid date or datetime, month value is outside expected range of 1-12",
      },
    ]);
  });

  it("空白代码是字段级错误", () => {
    assert.deepEqual(detailsOf(() => validateDataRequest({ ...BASE, symbol: "  " })), [
      { loc: ["body", "symbol"], msg: "Value error, 证券代码不能为空" },
    ]);
  });

  it("收集全部字段错误而不是首个", () => {
    const details = detailsOf(() =>
      validateDataRequest({ ...BASE, source: "unknown", warmup_bars: -1, asset_type: "bond" }),
    );
    assert.equal(details.length, 3);
    assert.deepEqual(
      details.map((item) => item.loc[1]),
      ["source", "asset_type", "warmup_bars"],
    );
  });
});

describe("validateDataRequest 模型级错误", () => {
  it("无法识别的代码", () => {
    assert.deepEqual(detailsOf(() => validateDataRequest({ ...BASE, symbol: "贵州茅台" })), [
      { loc: ["body"], msg: "Value error, 无法识别证券代码，请使用 600519.SH 或 sh.600519 格式" },
    ]);
  });

  it("日期顺序", () => {
    assert.deepEqual(
      detailsOf(() => validateDataRequest({ ...BASE, start: "2024-05-01", end: "2024-01-01" })),
      [{ loc: ["body"], msg: "Value error, 日期范围必须满足 start <= end <= until" }],
    );
  });

  it("字段级有错时不执行模型级校验", () => {
    // source 非法 + 日期顺序错误 → 只报字段级
    const details = detailsOf(() =>
      validateDataRequest({ ...BASE, source: "unknown", start: "2024-05-01", end: "2024-01-01" }),
    );
    assert.equal(details.length, 1);
    assert.deepEqual(details[0]?.loc, ["body", "source"]);
  });
});

describe("validateDataRequest 归一化", () => {
  it("规范化代码并应用默认值", () => {
    const { warmup_bars: _w, refresh: _r, ...rest } = BASE;
    const request = validateDataRequest(rest);
    assert.equal(request.symbol, "600519.SH");
    assert.equal(request.warmup_bars, 500);
    assert.equal(request.refresh, false);
  });

  it("接受 sh.600519 写法并归一化", () => {
    assert.equal(validateDataRequest({ ...BASE, symbol: "sh.600519" }).symbol, "600519.SH");
  });

  it("忽略多余字段", () => {
    const request = validateDataRequest({ ...BASE, zzz: 1, nested: { a: 2 } });
    assert.equal(request.symbol, "600519.SH");
  });

  it("lax 模式强制转换", () => {
    const request = validateDataRequest({ ...BASE, warmup_bars: "120", refresh: "true" });
    assert.equal(request.warmup_bars, 120);
    assert.equal(request.refresh, true);
  });

  it("非对象 body", () => {
    assert.deepEqual(detailsOf(() => validateDataRequest([1, 2])), [
      { loc: ["body"], msg: "Input should be a valid dictionary or object to extract fields from" },
    ]);
    assert.deepEqual(detailsOf(() => validateDataRequest(42)), [
      { loc: ["body"], msg: "Input should be a valid dictionary or object to extract fields from" },
    ]);
  });
});

describe("validateReplayRequest", () => {
  it("cursor 越界与缺字段", () => {
    assert.deepEqual(detailsOf(() => validateReplayRequest({ dataset_id: "x", cursor: 0 })), [
      { loc: ["body", "cursor"], msg: "Input should be greater than or equal to 1" },
    ]);
    assert.deepEqual(detailsOf(() => validateReplayRequest({ dataset_id: "x" })), [
      { loc: ["body", "cursor"], msg: "Field required" },
    ]);
  });

  it("min_bi_len 区间", () => {
    assert.deepEqual(
      detailsOf(() => validateReplayRequest({ dataset_id: "x", cursor: 1, min_bi_len: 99 })),
      [{ loc: ["body", "min_bi_len"], msg: "Input should be less than or equal to 20" }],
    );
    assert.deepEqual(
      detailsOf(() => validateReplayRequest({ dataset_id: "x", cursor: 1, min_bi_len: 2 })),
      [{ loc: ["body", "min_bi_len"], msg: "Input should be greater than or equal to 3" }],
    );
  });

  it("默认值", () => {
    const request = validateReplayRequest({ dataset_id: "x", cursor: 7 });
    assert.equal(request.min_bi_len, 6);
    assert.equal(request.cursor, 7);
  });
});

describe("validateStrategyReplayRequest", () => {
  it("缺字段与 cursor 越界", () => {
    assert.deepEqual(detailsOf(() => validateStrategyReplayRequest({ dataset_id: "x", cursor: 0 })), [
      { loc: ["body", "cursor"], msg: "Input should be greater than or equal to 1" },
      { loc: ["body", "strategy"], msg: "Field required" },
    ]);
    assert.deepEqual(detailsOf(() => validateStrategyReplayRequest({ cursor: 1, strategy: "ma_cross" })), [
      { loc: ["body", "dataset_id"], msg: "Field required" },
    ]);
  });

  it("params 缺省为空对象", () => {
    const request = validateStrategyReplayRequest({ dataset_id: "x", cursor: 3, strategy: "ma_cross" });
    assert.deepEqual(request, { dataset_id: "x", cursor: 3, strategy: "ma_cross", params: {} });
  });

  it("params 必须是有限数值", () => {
    assert.deepEqual(
      detailsOf(() =>
        validateStrategyReplayRequest({
          dataset_id: "x",
          cursor: 1,
          strategy: "ma_cross",
          params: { fast: "5", slow: Number.NaN, ok: 20 },
        }),
      ),
      [
        { loc: ["body", "params", "fast"], msg: "Input should be a valid number" },
        { loc: ["body", "params", "slow"], msg: "Input should be a valid number" },
      ],
    );
    assert.deepEqual(
      detailsOf(() => validateStrategyReplayRequest({ dataset_id: "x", cursor: 1, strategy: "ma_cross", params: [5] })),
      [{ loc: ["body", "params"], msg: "Input should be a valid dictionary or object to extract fields from" }],
    );
  });

  it("非对象 body", () => {
    assert.deepEqual(detailsOf(() => validateStrategyReplayRequest("x")), [
      { loc: ["body"], msg: "Input should be a valid dictionary or object to extract fields from" },
    ]);
  });
});

describe("parseJsonBody", () => {
  const json = JSON.stringify(BASE);

  it("空 body", () => {
    assert.deepEqual(detailsOf(() => parseJsonBody(Buffer.alloc(0), "application/json")), [
      { loc: ["body"], msg: "Field required" },
    ]);
  });

  it("畸形 JSON", () => {
    assert.deepEqual(detailsOf(() => parseJsonBody(Buffer.from("{not json"), "application/json")), [
      { loc: ["body", 1], msg: "JSON decode error" },
    ]);
  });

  it("无 content-type 时仍按 JSON 解析", () => {
    assert.deepEqual(parseJsonBody(Buffer.from(json), undefined), BASE);
  });

  it("application/json 与 application/*+json 都解析", () => {
    assert.deepEqual(parseJsonBody(Buffer.from(json), "application/json"), BASE);
    assert.deepEqual(parseJsonBody(Buffer.from(json), "application/json; charset=utf-8"), BASE);
    assert.deepEqual(parseJsonBody(Buffer.from(json), "application/vnd.api+json"), BASE);
  });

  it("其他 content-type 视为非对象", () => {
    assert.deepEqual(detailsOf(() => parseJsonBody(Buffer.from(json), "text/plain")), [
      { loc: ["body"], msg: "Input should be a valid dictionary or object to extract fields from" },
    ]);
  });
});
