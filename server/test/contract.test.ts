/**
 * 契约测试 —— 用真实侧车 / DuckDB / 名称库跑完整 HTTP 链路。
 *
 * `tests/test_sidecar.py` 与 `tests/test_chan.py` 覆盖 czsc 指纹；
 * 这里覆盖 Node 侧的路由、错误信封、注册表与名称注入。
 */

import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { buildApp } from "../src/app.ts";
import { loadConfig } from "../src/config.ts";
import { createDuckDBClient, type DuckDBClient } from "../src/lib/duckdb.ts";
import { createNamesClient } from "../src/lib/names.ts";
import { DatasetRegistry } from "../src/lib/registry.ts";
import { SidecarClient } from "../src/lib/sidecar.ts";
import type { FastifyInstance } from "fastify";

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

let app: FastifyInstance;
let sidecar: SidecarClient;
let duckdb: DuckDBClient;

before(async () => {
  const config = loadConfig();
  sidecar = new SidecarClient({
    python: config.python,
    cwd: config.repoRoot,
    startupTimeoutMs: config.sidecarStartupTimeoutMs,
    timeoutMs: config.sidecarTimeoutMs,
  });
  await sidecar.start();
  duckdb = await createDuckDBClient(config.duckdbPath);
  const names = createNamesClient(config.namesDbPath, (message) => {
    process.stderr.write(`${message}\n`);
  });
  app = await buildApp({
    config: { ...config, staticMode: "legacy" },
    sidecar,
    duckdb,
    names,
    registry: new DatasetRegistry(20),
  });
  await app.ready();
});

after(async () => {
  await app?.close();
  duckdb?.close();
  await sidecar?.stop();
});

async function createDataset(body: unknown = BASE) {
  const response = await app.inject({
    method: "POST",
    url: "/api/datasets",
    headers: { "content-type": "application/json" },
    payload: JSON.stringify(body),
  });
  return { response, body: response.json() };
}

describe("POST /api/datasets", () => {
  it("返回完整契约字段与裸 application/json", async () => {
    const { response, body } = await createDataset();
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["content-type"], "application/json");

    assert.match(body.dataset_id, /^[0-9a-f]{32}$/);
    assert.deepEqual(Object.keys(body).sort(), [
      "bars",
      "dataset_id",
      "initial_cursor",
      "max_cursor",
      "meta",
      "warmup",
    ]);
    assert.deepEqual(Object.keys(body.meta).sort(), [
      "adjust",
      "asset_type",
      "name",
      "source",
      "symbol",
      "warmup_actual",
      "warnings",
    ]);
    assert.equal(body.meta.source, "duckdb");
    assert.equal(body.meta.symbol, "600519.SH");
    assert.equal(body.meta.adjust, "qfq");
    assert.equal(body.meta.asset_type, "stock");
    assert.equal(body.meta.warmup_actual, 0);
    assert.deepEqual(body.meta.warnings, []);
    assert.equal(body.warmup.length, 0);
    assert.equal(body.bars.length, body.max_cursor);
    // initial_cursor = 日期 <= end 的 bar 数
    assert.equal(body.initial_cursor, body.bars.filter((bar: { date: string }) => bar.date <= BASE.end).length);
  });

  it("Bar 字段齐全，timestamp 是上海零点", async () => {
    const { body } = await createDataset();
    const bar = body.bars[0];
    assert.deepEqual(Object.keys(bar).sort(), [
      "amount",
      "amplitude",
      "close",
      "date",
      "high",
      "low",
      "open",
      "pct_change",
      "timestamp",
      "volume",
      "volume_ratio",
    ]);
    assert.equal(bar.timestamp, Date.parse(`${bar.date}T00:00:00+08:00`));
    // 无预热时首根没有前收，也没有 5 日量能历史
    assert.equal(bar.pct_change, null);
    assert.equal(bar.amplitude, null);
    assert.equal(bar.volume_ratio, null);
    assert.equal(typeof body.bars[1].pct_change, "number");
    assert.equal(body.bars[4].volume_ratio, null);
    assert.equal(typeof body.bars[5].volume_ratio, "number");
  });

  it("注入股票名称", async () => {
    const { body } = await createDataset();
    assert.equal(body.meta.name, "贵州茅台");
  });

  it("未收录的代码回退为 null", async () => {
    const { body } = await createDataset({ ...BASE, symbol: "430047.BJ", asset_type: "stock" });
    // 北交所代码在 stock_basic 里没有记录
    if (body.meta) {
      assert.equal(body.meta.name, null);
    }
  });

  it("预热不足时给出 warning", async () => {
    const { body } = await createDataset({ ...BASE, warmup_bars: 5000 });
    assert.ok(body.meta.warnings.some((item: string) => item.includes("预热K线不足")));
  });

  it("DuckDB 只支持股票", async () => {
    const { response, body } = await createDataset({ ...BASE, asset_type: "index" });
    assert.equal(response.statusCode, 400);
    assert.equal(body.error.code, "UNSUPPORTED_ASSET");
    assert.equal(body.error.message, "DuckDB 数据源仅支持股票，指数和 ETF 请使用 Baostock");
  });

  it("查询区间无数据", async () => {
    const { response, body } = await createDataset({
      ...BASE,
      start: "1990-01-01",
      end: "1990-01-02",
      until: "1990-01-03",
    });
    assert.equal(response.statusCode, 404);
    assert.equal(body.error.code, "NO_DATA");
  });

  it("校验失败返回 Pydantic 形状的 details", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/datasets",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ ...BASE, source: "unknown" }),
    });
    assert.equal(response.statusCode, 422);
    const body = response.json();
    assert.equal(body.error.code, "invalid_request");
    assert.equal(body.error.message, "请求参数不完整或格式错误，请检查输入。");
    assert.deepEqual(body.error.details, [
      { loc: ["body", "source"], msg: "Input should be 'duckdb' or 'baostock'" },
    ]);
  });

  it("畸形 JSON", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/datasets",
      headers: { "content-type": "application/json" },
      payload: "{not json",
    });
    assert.equal(response.statusCode, 422);
    assert.deepEqual(response.json().error.details, [{ loc: ["body", 1], msg: "JSON decode error" }]);
  });

  it("空 body", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/datasets",
      headers: { "content-type": "application/json" },
      payload: "",
    });
    assert.equal(response.statusCode, 422);
    assert.deepEqual(response.json().error.details, [{ loc: ["body"], msg: "Field required" }]);
  });
});

describe("POST /api/replay", () => {
  it("返回缠论结构且与数据集一致", async () => {
    const { body: dataset } = await createDataset();
    const response = await app.inject({
      method: "POST",
      url: "/api/replay",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ dataset_id: dataset.dataset_id, cursor: dataset.max_cursor, min_bi_len: 6 }),
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["content-type"], "application/json");

    const snapshot = response.json();
    assert.deepEqual(Object.keys(snapshot).sort(), [
      "active_bi",
      "bar",
      "confirmed_bis",
      "cursor",
      "date",
      "fractals",
      "signals",
      "zs",
    ]);
    assert.equal(snapshot.cursor, dataset.max_cursor);
    assert.equal(snapshot.date, dataset.bars.at(-1).date);
    assert.deepEqual(snapshot.bar, dataset.bars.at(-1));

    for (const bi of snapshot.confirmed_bis) {
      assert.ok(bi.start_timestamp < bi.end_timestamp);
      assert.ok(["Up", "Down"].includes(bi.direction));
      if (bi.direction === "Up") assert.ok(bi.start_value < bi.end_value);
      else assert.ok(bi.start_value > bi.end_value);
    }
    for (const fx of snapshot.fractals) {
      assert.deepEqual(Object.keys(fx).sort(), ["mark", "timestamp", "value"]);
      assert.ok(["顶", "底"].includes(fx.mark));
    }
    for (const zs of snapshot.zs) {
      assert.deepEqual(Object.keys(zs).sort(), [
        "dd",
        "edt",
        "end_timestamp",
        "gg",
        "sdt",
        "start_timestamp",
        "zd",
        "zg",
      ]);
      assert.ok(zs.sdt <= zs.edt);
      assert.equal(zs.start_timestamp, zs.sdt);
      assert.equal(zs.end_timestamp, zs.edt);
    }
    assert.ok(Array.isArray(snapshot.signals));
    for (const signal of snapshot.signals) {
      assert.deepEqual(Object.keys(signal).sort(), [
        "date",
        "kind",
        "label",
        "price",
        "signal",
        "timestamp",
      ]);
      assert.ok(["buy", "sell"].includes(signal.kind));
      assert.ok(signal.timestamp <= snapshot.bar.timestamp);
      assert.ok(Number.isFinite(signal.price));
      assert.ok(signal.label.includes(signal.kind === "buy" ? "买" : "卖"));
    }
  });

  it("同一 cursor 幂等，回放后再回退结果不变", async () => {
    const { body: dataset } = await createDataset();
    const replayAt = async (cursor: number) =>
      (
        await app.inject({
          method: "POST",
          url: "/api/replay",
          headers: { "content-type": "application/json" },
          payload: JSON.stringify({ dataset_id: dataset.dataset_id, cursor }),
        })
      ).body;

    const initial = await replayAt(20);
    await replayAt(45);
    assert.equal(await replayAt(20), initial);
  });

  it("cursor 越界", async () => {
    const { body: dataset } = await createDataset();
    const response = await app.inject({
      method: "POST",
      url: "/api/replay",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ dataset_id: dataset.dataset_id, cursor: dataset.max_cursor + 1 }),
    });
    assert.equal(response.statusCode, 422);
    const body = response.json();
    assert.equal(body.error.code, "invalid_cursor");
    assert.match(body.error.message, /cursor 必须满足 1 <= cursor <= \d+/);
  });

  it("未知 dataset_id → 410", async () => {
    const response = await app.inject({
      method: "POST",
      url: "/api/replay",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify({ dataset_id: "0".repeat(32), cursor: 1 }),
    });
    assert.equal(response.statusCode, 410);
    assert.deepEqual(response.json().error, {
      code: "dataset_not_found",
      message: "数据集已失效，请重新加载标的。",
      details: {},
    });
  });

  it("min_bi_len 改变结果", async () => {
    const { body: dataset } = await createDataset();
    const at = async (minBiLen: number) =>
      (
        await app.inject({
          method: "POST",
          url: "/api/replay",
          headers: { "content-type": "application/json" },
          payload: JSON.stringify({
            dataset_id: dataset.dataset_id,
            cursor: dataset.max_cursor,
            min_bi_len: minBiLen,
          }),
        })
      ).json();

    const loose = await at(3);
    const strict = await at(20);
    assert.ok(loose.confirmed_bis.length >= strict.confirmed_bis.length);
  });
});

describe("GET /api/symbols", () => {
  it("按名称命中并返回裸 application/json", async () => {
    const response = await app.inject({ method: "GET", url: `/api/symbols?q=${encodeURIComponent("茅台")}` });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["content-type"], "application/json");
    const body = response.json();
    assert.equal(body.query, "茅台");
    assert.equal(body.total, 1);
    assert.deepEqual(body.items[0], {
      symbol: "600519.SH",
      code: "600519",
      name: "贵州茅台",
      asset_type: "stock",
      status: "listed",
    });
  });

  it("按代码前缀命中，limit 截断但 total 不截断", async () => {
    const response = await app.inject({ method: "GET", url: "/api/symbols?q=6005&limit=3" });
    const body = response.json();
    assert.equal(body.items.length, 3);
    assert.ok(body.total >= 3);
    assert.ok(body.items.every((item: { code: string }) => item.code.startsWith("6005")));
  });

  it("空关键字与非法 limit 都安全返回", async () => {
    const empty = (await app.inject({ method: "GET", url: "/api/symbols" })).json();
    assert.deepEqual(empty, { query: "", total: 0, items: [] });

    const fallback = (await app.inject({ method: "GET", url: "/api/symbols?q=银行&limit=abc" })).json();
    assert.equal(fallback.items.length, 20);
  });
});

describe("GET /api/strategies", () => {
  it("返回策略清单与参数声明", async () => {
    const response = await app.inject({ method: "GET", url: "/api/strategies" });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["content-type"], "application/json");

    const body = response.json();
    assert.deepEqual(
      body.strategies.map((item: { id: string }) => item.id),
      ["ma_cross", "macd_cross", "rsi_reversion"],
    );
    for (const strategy of body.strategies) {
      assert.ok(strategy.name);
      assert.ok(strategy.params.length > 0);
      for (const spec of strategy.params) {
        assert.deepEqual(Object.keys(spec).sort(), ["default", "kind", "label", "max", "min", "name", "step"]);
      }
    }
  });
});

describe("POST /api/strategy/replay", () => {
  async function strategyReplay(payload: unknown) {
    const response = await app.inject({
      method: "POST",
      url: "/api/strategy/replay",
      headers: { "content-type": "application/json" },
      payload: JSON.stringify(payload),
    });
    return { response, body: response.json() };
  }

  it("返回与缠论信号同形状的事件，且不早于当前 cursor", async () => {
    const { body: dataset } = await createDataset();
    const { response, body } = await strategyReplay({
      dataset_id: dataset.dataset_id,
      cursor: dataset.max_cursor,
      strategy: "ma_cross",
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.headers["content-type"], "application/json");

    assert.deepEqual(Object.keys(body).sort(), ["cursor", "date", "signals", "strategy"]);
    assert.equal(body.strategy, "ma_cross");
    assert.equal(body.cursor, dataset.max_cursor);
    assert.equal(body.date, dataset.bars.at(-1).date);
    assert.ok(body.signals.length > 0);
    for (const signal of body.signals) {
      assert.deepEqual(Object.keys(signal).sort(), ["date", "kind", "label", "price", "signal", "timestamp"]);
      assert.ok(["buy", "sell"].includes(signal.kind));
      assert.ok(Number.isFinite(signal.price));
      assert.ok(signal.timestamp <= dataset.bars.at(-1).timestamp);
      assert.ok(signal.signal.startsWith("ma_cross:"));
    }
  });

  it("同一 cursor 幂等，前进后回退结果不变", async () => {
    const { body: dataset } = await createDataset();
    const at = async (cursor: number) =>
      (await strategyReplay({ dataset_id: dataset.dataset_id, cursor, strategy: "macd_cross" })).response.body;

    const initial = await at(20);
    await at(45);
    assert.equal(await at(20), initial);
  });

  it("cursor 越界 → 422 invalid_cursor", async () => {
    const { body: dataset } = await createDataset();
    const { response, body } = await strategyReplay({
      dataset_id: dataset.dataset_id,
      cursor: dataset.max_cursor + 1,
      strategy: "ma_cross",
    });
    assert.equal(response.statusCode, 422);
    assert.equal(body.error.code, "invalid_cursor");
  });

  it("未知 dataset_id → 410", async () => {
    const { response, body } = await strategyReplay({
      dataset_id: "0".repeat(32),
      cursor: 1,
      strategy: "ma_cross",
    });
    assert.equal(response.statusCode, 410);
    assert.deepEqual(body.error, {
      code: "dataset_not_found",
      message: "数据集已失效，请重新加载标的。",
      details: {},
    });
  });

  it("未知策略 → 404，非法参数 → 422", async () => {
    const { body: dataset } = await createDataset();
    const unknown = await strategyReplay({
      dataset_id: dataset.dataset_id,
      cursor: 10,
      strategy: "nope",
    });
    assert.equal(unknown.response.statusCode, 404);
    assert.equal(unknown.body.error.code, "UNKNOWN_STRATEGY");

    const invalid = await strategyReplay({
      dataset_id: dataset.dataset_id,
      cursor: 10,
      strategy: "ma_cross",
      params: { fast: 50, slow: 20 },
    });
    assert.equal(invalid.response.statusCode, 422);
    assert.equal(invalid.body.error.code, "INVALID_STRATEGY_PARAM");
  });
});

describe("路由层", () => {
  it("GET / 返回旧前端页面", async () => {
    const response = await app.inject({ method: "GET", url: "/" });
    assert.equal(response.statusCode, 200);
    assert.match(String(response.headers["content-type"]), /text\/html/);
  });

  it("GET /favicon.ico → 204 空 body", async () => {
    const response = await app.inject({ method: "GET", url: "/favicon.ico" });
    assert.equal(response.statusCode, 204);
    assert.equal(response.body, "");
  });

  it("GET /static/app.js", async () => {
    const response = await app.inject({ method: "GET", url: "/static/app.js" });
    assert.equal(response.statusCode, 200);
  });

  it("未知路径 → 404 Starlette 形状", async () => {
    const response = await app.inject({ method: "GET", url: "/nope" });
    assert.equal(response.statusCode, 404);
    assert.equal(response.headers["content-type"], "application/json");
    assert.deepEqual(response.json(), { detail: "Not Found" });
  });

  it("方法不匹配 → 405 Starlette 形状", async () => {
    const cases: Array<[string, string]> = [
      ["GET", "/api/datasets"],
      ["GET", "/api/replay"],
      ["PUT", "/api/replay"],
      ["POST", "/api/symbols"],
      ["POST", "/"],
    ];
    for (const [method, url] of cases) {
      const response = await app.inject({ method: method as "GET" | "PUT" | "POST", url });
      assert.equal(response.statusCode, 405, `${method} ${url}`);
      assert.deepEqual(response.json(), { detail: "Method Not Allowed" });
    }
  });

  it("静态目录与非 GET 方法", async () => {
    assert.equal((await app.inject({ method: "GET", url: "/static/" })).statusCode, 404);
    assert.equal((await app.inject({ method: "POST", url: "/static/app.js" })).statusCode, 405);
    assert.equal((await app.inject({ method: "GET", url: "/static/missing.js" })).statusCode, 404);
  });
});

describe("注册表 LRU", () => {
  it("超容量时淘汰最旧的", () => {
    const registry = new DatasetRegistry(2);
    const a = registry.create(BASE as never);
    const b = registry.create(BASE as never);
    assert.deepEqual(a.evicted, []);
    assert.deepEqual(b.evicted, []);
    const c = registry.create(BASE as never);
    assert.deepEqual(c.evicted, [a.entry.id]);
    assert.equal(registry.has(a.entry.id), false);
    assert.equal(registry.has(b.entry.id), true);
    assert.equal(registry.has(c.entry.id), true);
  });

  it("容量 0 表示不限制", () => {
    const registry = new DatasetRegistry(0);
    for (let i = 0; i < 50; i += 1) {
      assert.deepEqual(registry.create(BASE as never).evicted, []);
    }
    assert.equal(registry.size(), 50);
  });
});
