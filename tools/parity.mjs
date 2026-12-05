#!/usr/bin/env node
/**
 * 新旧服务响应对比。
 *
 * 同时起旧 FastAPI（:8001）与新 Node（:8002），跑同一组 fixture，逐字段 diff。
 * czsc 是 Rust 编译产物，肉眼比对不靠谱，这是唯一可信的基准。
 *
 * 归一化规则：
 * - `dataset_id` 只断言"32 位小写十六进制"，不比对具体值（两边各自生成）
 * - `meta.name` 排除在"必须相同"集合外，单独断言 `old === null`
 * - 对象 key 递归排序后比较
 * - 数字按解析后的值精确比较（`/api/datasets` 不做文本比对：JS 与 Python
 *   的浮点序列化格式不同，如 `1e-05` vs `0.00001`）
 * - `/api/replay` 做**原始文本逐字节**比对（Node 透传 Python 序列化的文本）
 * - `details[].msg` 只做存在性检查（Pydantic v2 文案无法在 Node 侧完全复刻）
 * - `content-type` 必须精确等于 `application/json`
 */

import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OLD_PORT = 8001;
const NEW_PORT = 8002;
const OLD_BASE = `http://127.0.0.1:${OLD_PORT}`;
const NEW_BASE = `http://127.0.0.1:${NEW_PORT}`;
const OUT_DIR = path.join(REPO_ROOT, "parity", "out");

const includeBaostock = process.argv.includes("--baostock");

// ── 工具 ────────────────────────────────────────────────────────────────

function sortDeep(value) {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, sortDeep(value[key])]),
    );
  }
  return value;
}

async function post(base, urlPath, { body, raw, headers } = {}) {
  const init = {
    method: "POST",
    headers: headers ?? (raw === undefined ? { "content-type": "application/json" } : {}),
  };
  if (raw !== undefined) init.body = raw;
  else if (body !== undefined) init.body = JSON.stringify(body);
  const response = await fetch(base + urlPath, init);
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, contentType: response.headers.get("content-type"), text, json };
}

async function get(base, urlPath, method = "GET") {
  const response = await fetch(base + urlPath, { method });
  const text = await response.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: response.status, contentType: response.headers.get("content-type"), text, json };
}

const failures = [];
const notes = [];

function check(label, condition, detail) {
  if (!condition) {
    failures.push(`${label}: ${detail}`);
  }
}

function diffValues(label, oldValue, newValue, pathPrefix = "") {
  if (oldValue === newValue) return;
  if (typeof oldValue === "number" && typeof newValue === "number") {
    if (Number.isNaN(oldValue) && Number.isNaN(newValue)) return;
    check(label, false, `数值不同 ${pathPrefix}: old=${oldValue} new=${newValue}`);
    return;
  }
  if (Array.isArray(oldValue) && Array.isArray(newValue)) {
    if (oldValue.length !== newValue.length) {
      check(label, false, `数组长度不同 ${pathPrefix}: old=${oldValue.length} new=${newValue.length}`);
      return;
    }
    for (let i = 0; i < oldValue.length; i += 1) {
      diffValues(label, oldValue[i], newValue[i], `${pathPrefix}[${i}]`);
    }
    return;
  }
  if (oldValue && newValue && typeof oldValue === "object" && typeof newValue === "object") {
    const keys = new Set([...Object.keys(oldValue), ...Object.keys(newValue)]);
    for (const key of keys) {
      diffValues(label, oldValue[key], newValue[key], `${pathPrefix}.${key}`);
    }
    return;
  }
  check(label, false, `值不同 ${pathPrefix}: old=${JSON.stringify(oldValue)} new=${JSON.stringify(newValue)}`);
}

// ── fixture ─────────────────────────────────────────────────────────────

const BASE_DUCKDB = {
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

const DATASET_FIXTURES = [
  { name: "duckdb 600519 qfq 无预热", body: BASE_DUCKDB, cursors: [1, 10, 20, 30, 51] },
  { name: "duckdb 600519 qfq 预热 60", body: { ...BASE_DUCKDB, warmup_bars: 60 }, cursors: [1, 20, 51] },
  { name: "duckdb 600519 hfq 预热 500", body: { ...BASE_DUCKDB, adjust: "hfq", warmup_bars: 500 }, cursors: [5, 30] },
  { name: "duckdb 600519 raw", body: { ...BASE_DUCKDB, adjust: "raw" }, cursors: [1, 25] },
  {
    name: "duckdb 000001.SZ 预热 120",
    body: { ...BASE_DUCKDB, symbol: "000001.SZ", warmup_bars: 120 },
    cursors: [1, 40],
  },
  {
    name: "duckdb 宽初始区间",
    body: { ...BASE_DUCKDB, start: "2018-01-01", end: "2024-01-20", until: "2024-03-20" },
    cursors: [1, 200],
  },
];

if (includeBaostock) {
  DATASET_FIXTURES.push(
    {
      name: "baostock 600519 qfq 预热 30",
      body: { ...BASE_DUCKDB, source: "baostock", warmup_bars: 30 },
      cursors: [1, 20],
    },
    {
      name: "baostock 510880 ETF hfq",
      body: {
        ...BASE_DUCKDB,
        source: "baostock",
        symbol: "510880.SH",
        asset_type: "etf",
        adjust: "hfq",
        warmup_bars: 30,
      },
      cursors: [1, 20],
    },
  );
}

/** 单请求 fixture：只比对 status / content-type / error.code / details[].loc。 */
const ERROR_FIXTURES = [
  { name: "缺 source", body: omit(BASE_DUCKDB, "source") },
  { name: "非法 source", body: { ...BASE_DUCKDB, source: "unknown" } },
  { name: "warmup_bars 非数字", body: { ...BASE_DUCKDB, warmup_bars: "abc" } },
  { name: "warmup_bars -1", body: { ...BASE_DUCKDB, warmup_bars: -1 } },
  { name: "warmup_bars 5001", body: { ...BASE_DUCKDB, warmup_bars: 5001 } },
  { name: "非法日期", body: { ...BASE_DUCKDB, start: "2024-13-45" } },
  { name: "日期顺序错误", body: { ...BASE_DUCKDB, start: "2024-05-01", end: "2024-01-01" } },
  { name: "中文代码", body: { ...BASE_DUCKDB, symbol: "贵州茅台" } },
  { name: "空白代码", body: { ...BASE_DUCKDB, symbol: "  " } },
  { name: "duckdb 指数", body: { ...BASE_DUCKDB, asset_type: "index" } },
  { name: "无数据区间", body: { ...BASE_DUCKDB, start: "1990-01-01", end: "1990-01-02", until: "1990-01-03" } },
  { name: "多余字段", body: { ...BASE_DUCKDB, zzz: 1 }, expectOk: true },
  { name: "数组 body", raw: "[1,2]" },
  { name: "标量 body", raw: "42" },
  { name: "畸形 JSON", raw: "{not json" },
  { name: "空 body", raw: "" },
  { name: "无 content-type", raw: JSON.stringify(BASE_DUCKDB), headers: {}, expectOk: true },
  { name: "错误 content-type", raw: JSON.stringify(BASE_DUCKDB), headers: { "content-type": "text/plain" } },
];

const REPLAY_ERROR_FIXTURES = [
  { name: "cursor 0", body: { dataset_id: "x", cursor: 0 } },
  { name: "缺 cursor", body: { dataset_id: "x" } },
  { name: "min_bi_len 99", body: { dataset_id: "x", cursor: 1, min_bi_len: 99 } },
  { name: "min_bi_len 2", body: { dataset_id: "x", cursor: 1, min_bi_len: 2 } },
  { name: "cursor 字符串", body: { dataset_id: "x", cursor: "abc" } },
  { name: "未知 dataset_id", body: { dataset_id: "0".repeat(32), cursor: 1 } },
];

const ROUTE_FIXTURES = [
  { name: "GET /", method: "GET", path: "/" },
  { name: "GET /favicon.ico", method: "GET", path: "/favicon.ico" },
  { name: "GET /static/app.js", method: "GET", path: "/static/app.js" },
  { name: "GET /static/missing.js", method: "GET", path: "/static/missing.js" },
  { name: "GET /static/", method: "GET", path: "/static/" },
  { name: "POST /static/app.js", method: "POST", path: "/static/app.js" },
  { name: "GET /nope", method: "GET", path: "/nope" },
  { name: "GET /api/datasets", method: "GET", path: "/api/datasets" },
  { name: "PUT /api/replay", method: "PUT", path: "/api/replay" },
  { name: "POST /", method: "POST", path: "/" },
];

function omit(source, key) {
  const copy = { ...source };
  delete copy[key];
  return copy;
}

// ── 进程管理 ────────────────────────────────────────────────────────────

function waitForPort(base, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const attempt = async () => {
      try {
        await fetch(base + "/favicon.ico");
        resolve();
      } catch {
        if (Date.now() > deadline) reject(new Error(`${label} 启动超时`));
        else setTimeout(attempt, 200);
      }
    };
    void attempt();
  });
}

async function main() {
  await mkdir(OUT_DIR, { recursive: true });
  const report = { generatedBy: "tools/parity.mjs", fixtures: [] };

  const oldProc = spawn(
    path.join(REPO_ROOT, ".venv", "bin", "python"),
    ["-m", "uvicorn", "app:app", "--host", "127.0.0.1", "--port", String(OLD_PORT), "--log-level", "warning"],
    { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] },
  );
  const newProc = spawn("node", [path.join(REPO_ROOT, "server", "src", "index.ts")], {
    cwd: REPO_ROOT,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      KLINE_PORT: String(NEW_PORT),
      KLINE_STATIC_MODE: "legacy",
    },
  });

  const tail = { old: "", new: "" };
  oldProc.stdout.on("data", (d) => (tail.old += d));
  oldProc.stderr.on("data", (d) => (tail.old += d));
  newProc.stdout.on("data", (d) => (tail.new += d));
  newProc.stderr.on("data", (d) => (tail.new += d));

  try {
    await Promise.all([waitForPort(OLD_BASE, "旧 FastAPI"), waitForPort(NEW_BASE, "新 Node")]);

    // ── 路由层 ─────────────────────────────────────────────────────────
    for (const fixture of ROUTE_FIXTURES) {
      const [oldRes, newRes] = await Promise.all([
        get(OLD_BASE, fixture.path, fixture.method),
        get(NEW_BASE, fixture.path, fixture.method),
      ]);
      const label = `路由 ${fixture.name}`;
      check(label, oldRes.status === newRes.status, `status old=${oldRes.status} new=${newRes.status}`);
      if (fixture.path === "/favicon.ico" || fixture.path === "/" || fixture.path.startsWith("/static/app")) {
        // 二进制/HTML 内容逐字节比对
        check(label, oldRes.text === newRes.text, `响应体不同（长度 old=${oldRes.text.length} new=${newRes.text.length}）`);
      } else {
        check(label, oldRes.text === newRes.text, `响应体不同 old=${oldRes.text} new=${newRes.text}`);
      }
      report.fixtures.push({ kind: "route", name: fixture.name, old: oldRes.status, new: newRes.status });
    }

    // ── 数据集 + 回放 ──────────────────────────────────────────────────
    for (const fixture of DATASET_FIXTURES) {
      const label = `数据集 ${fixture.name}`;
      const [oldRes, newRes] = await Promise.all([
        post(OLD_BASE, "/api/datasets", { body: fixture.body }),
        post(NEW_BASE, "/api/datasets", { body: fixture.body }),
      ]);

      if (oldRes.status !== 200 || newRes.status !== 200) {
        check(label, oldRes.status === newRes.status, `status old=${oldRes.status} new=${newRes.status}`);
        notes.push(`${label}: 双方都非 200（old=${oldRes.status} new=${newRes.status}），跳过结构比对`);
        continue;
      }

      check(label, oldRes.contentType === "application/json", `旧服务 content-type=${oldRes.contentType}`);
      check(label, newRes.contentType === "application/json", `新服务 content-type=${newRes.contentType}`);

      const oldBody = oldRes.json;
      const newBody = newRes.json;
      check(label, /^[0-9a-f]{32}$/.test(newBody.dataset_id), `dataset_id 不是 32 位十六进制：${newBody.dataset_id}`);
      check(label, oldBody.meta.name === null, `旧服务 meta.name 应为 null，实际 ${oldBody.meta.name}`);

      // meta.name 是本次有意引入的差异，排除后比对
      const normalize = (body) => {
        const copy = { ...body, dataset_id: "<masked>" };
        copy.meta = { ...copy.meta, name: "<masked>" };
        return sortDeep(copy);
      };
      diffValues(label, normalize(oldBody), normalize(newBody));

      // ── 回放逐字节比对 ───────────────────────────────────────────────
      const maxCursor = oldBody.max_cursor;
      for (const cursor of [...fixture.cursors, maxCursor]) {
        if (cursor > maxCursor) continue;
        const replayLabel = `${label} / replay cursor=${cursor}`;
        const [oldReplay, newReplay] = await Promise.all([
          post(OLD_BASE, "/api/replay", {
            body: { dataset_id: oldBody.dataset_id, cursor, min_bi_len: 6 },
          }),
          post(NEW_BASE, "/api/replay", {
            body: { dataset_id: newBody.dataset_id, cursor, min_bi_len: 6 },
          }),
        ]);
        check(replayLabel, oldReplay.status === newReplay.status, `status old=${oldReplay.status} new=${newReplay.status}`);
        check(replayLabel, oldReplay.text === newReplay.text, `响应文本不同（长度 old=${oldReplay.text.length} new=${newReplay.text.length}）`);
        check(replayLabel, newReplay.contentType === "application/json", `content-type=${newReplay.contentType}`);
      }

      // cursor 越界
      const [oldOver, newOver] = await Promise.all([
        post(OLD_BASE, "/api/replay", { body: { dataset_id: oldBody.dataset_id, cursor: maxCursor + 1 } }),
        post(NEW_BASE, "/api/replay", { body: { dataset_id: newBody.dataset_id, cursor: maxCursor + 1 } }),
      ]);
      check(`${label} / cursor 越界`, oldOver.text === newOver.text, `old=${oldOver.text} new=${newOver.text}`);

      report.fixtures.push({
        kind: "dataset",
        name: fixture.name,
        bars: newBody.bars.length,
        maxCursor,
        nameResolved: newBody.meta.name,
      });
    }

    // ── 错误 fixture ───────────────────────────────────────────────────
    for (const fixture of ERROR_FIXTURES) {
      const label = `错误 ${fixture.name}`;
      const [oldRes, newRes] = await Promise.all([
        post(OLD_BASE, "/api/datasets", { body: fixture.body, raw: fixture.raw, headers: fixture.headers }),
        post(NEW_BASE, "/api/datasets", { body: fixture.body, raw: fixture.raw, headers: fixture.headers }),
      ]);
      check(label, oldRes.status === newRes.status, `status old=${oldRes.status} new=${newRes.status}`);
      check(label, newRes.contentType === "application/json", `content-type=${newRes.contentType}`);
      if (fixture.expectOk) continue;

      const oldError = oldRes.json?.error;
      const newError = newRes.json?.error;
      check(label, Boolean(oldError) === Boolean(newError), `错误信封存在性不同`);
      if (oldError && newError) {
        check(label, oldError.code === newError.code, `code old=${oldError.code} new=${newError.code}`);
        check(label, oldError.message === newError.message, `message old=${oldError.message} new=${newError.message}`);
        // details 可能是 list[{loc,msg}]（校验错误）、字符串（ProviderError）或 {}
        const toLocs = (details) =>
          Array.isArray(details) ? details.map((item) => JSON.stringify(item?.loc)) : [typeof details];
        const oldLocs = toLocs(oldError.details);
        const newLocs = toLocs(newError.details);
        check(label, JSON.stringify(oldLocs) === JSON.stringify(newLocs), `loc old=${oldLocs} new=${newLocs}`);
        for (const item of Array.isArray(newError.details) ? newError.details : []) {
          check(label, typeof item?.msg === "string" && item.msg.length > 0, `msg 缺失：${JSON.stringify(item)}`);
        }
      }
      report.fixtures.push({ kind: "error", name: fixture.name, status: newRes.status });
    }

    for (const fixture of REPLAY_ERROR_FIXTURES) {
      const label = `回放错误 ${fixture.name}`;
      const [oldRes, newRes] = await Promise.all([
        post(OLD_BASE, "/api/replay", { body: fixture.body }),
        post(NEW_BASE, "/api/replay", { body: fixture.body }),
      ]);
      check(label, oldRes.status === newRes.status, `status old=${oldRes.status} new=${newRes.status}`);
      check(label, oldRes.text === newRes.text, `响应体不同 old=${oldRes.text} new=${newRes.text}`);
      report.fixtures.push({ kind: "replay-error", name: fixture.name, status: newRes.status });
    }
  } finally {
    oldProc.kill("SIGTERM");
    newProc.kill("SIGTERM");
    await new Promise((resolve) => setTimeout(resolve, 800));
    oldProc.kill("SIGKILL");
    newProc.kill("SIGKILL");
  }

  report.failures = failures;
  report.notes = notes;
  await writeFile(path.join(OUT_DIR, "report.json"), `${JSON.stringify(report, null, 2)}\n`, "utf8");

  console.log(`\n对比完成：${report.fixtures.length} 组 fixture，${failures.length} 处差异`);
  for (const note of notes) console.log(`  note: ${note}`);
  for (const failure of failures) console.log(`  FAIL: ${failure}`);
  if (tail.old.trim()) console.log(`\n旧服务日志尾部：\n${tail.old.split("\n").slice(-5).join("\n")}`);
  if (tail.new.trim()) console.log(`\n新服务日志尾部：\n${tail.new.split("\n").slice(-5).join("\n")}`);

  process.exit(failures.length > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error("对比脚本异常：", error);
  process.exit(2);
});
